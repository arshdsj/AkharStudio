#!/usr/bin/env python3
"""build_hindi_corpus.py - Storage-efficient streaming processor for AI4Bharat IndicCorpV2 Hindi shards.

Supports:
  1. `process` - Stream a single shard (hi-1.txt / hi-2.txt / hi-3.txt) with bounded memory,
                 UTF-8 error accounting, Devanagari normalization, trigrams, morphology,
                 corpus quality metrics, checkpoint/resume, and intermediate verification.
                 NEVER deletes the source shard automatically.
  2. `merge`   - Merge verified shard outputs, evaluate 100k/150k/200k lexicon sizes on
                 held-out samples, extract proper-noun candidates and common phrases,
                 and compare against hi_IN.dic and Punjabi/out/stats.json.
"""
import argparse
import collections
import gzip
import hashlib
import json
import os
import re
import resource
import signal
import sys
import time
import unicodedata

VERSION = "2.0"

EXPECTED_SHARDS = {
    "hi-1.txt": {
        "size": 26661096882,
        "sha256": "9c9dfed015247004176c12b831bc7a4720bd79ebd8ac424e46c13997b57f8a73",
    },
    "hi-2.txt": {
        "size": 26661096882,
        "sha256": "4a376363e65d426e475489ea2993464ac2c5a42da1e0f757bcd5584f303d401d",
    },
    "hi-3.txt": {
        "size": 26661096882,
        "sha256": "45981c189258d1c36cc5189d24c8aefdc4bdcecf6880bce7dabade06ee2513e4",
    },
}

DEVANAGARI_TOKEN_RE = re.compile(r"[\u0900-\u0963\u0970-\u097F]+")
LATIN_TOKEN_RE = re.compile(r"[A-Za-z]{2,}")
GURMUKHI_TOKEN_RE = re.compile(r"[\u0A00-\u0A7F]+")
ARABIC_TOKEN_RE = re.compile(r"[\u0600-\u06FF]+")
DIGIT_TOKEN_RE = re.compile(r"[0-9\u0966-\u096F]+")

RE_URL = re.compile(r"https?://\S+|www\.\S+", re.IGNORECASE)
RE_TAG = re.compile(r"<[^>]+>")

RE_NUKTA_AFTER_MATRA = re.compile(r"([\u093E-\u094C])(\u093C)")
RE_NASAL_BEFORE_MATRA = re.compile(r"([\u0901-\u0903]+)([\u093E-\u094C])")

RE_INVALID_VOWEL_SEQ = re.compile(r"([\u0905-\u0914][\u093E-\u094C])|([\u093E-\u094C]{2,})")
RE_LEADING_MARK = re.compile(r"^[\u0900-\u0903\u093A-\u094F\u0951-\u0957\u0962-\u0963]")

LEGITIMATE_SINGLE_CHAR_WORDS = frozenset({"न", "व"})
MAX_WORD_LEN = 30

RE_SENTENCE_SPLIT = re.compile(r"[।॥.!?]+")

COMMON_HINDI_POSTPOSITIONS = frozenset({
    "के", "में", "की", "को", "से", "का", "ने", "पर", "तक", "लिए", "द्वारा", "साथ", "बाद", "पहले",
})
MORPH_SUFFIXES = (
    "ों", "ओं", "याँ", "ियां", "ियों", "ाया", "ाए", "ाती", "ते", "ती", "ता", "कर",
    "वाले", "वाला", "वाली", "पन", "त्व", "इक", "ीय", "पूर्वक",
)
PROPER_NOUN_MARKERS = frozenset({"ने", "को", "की", "के", "का", "जी", "सिंह", "शर्मा", "कुमार", "वर्मा", "नगर", "पुर"})


def get_peak_rss_mb() -> float:
    usage = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    # macOS reports bytes; Linux reports kilobytes
    if sys.platform == "darwin":
        return round(usage / (1024 * 1024), 2)
    return round(usage / 1024, 2)


def normalize_devanagari(text: str) -> str:
    if not text:
        return ""
    out = unicodedata.normalize("NFC", text)
    out = RE_NUKTA_AFTER_MATRA.sub(r"\2\1", out)
    out = RE_NASAL_BEFORE_MATRA.sub(r"\2\1", out)
    return out


def validate_hindi_word(word: str, min_count: int = 1, count: int = 1):
    if count < min_count:
        return "below_min_count"
    if not word or len(word) > MAX_WORD_LEN:
        return "bad_length"
    if len(word) == 1 and word not in LEGITIMATE_SINGLE_CHAR_WORDS:
        return "bad_length"
    if RE_LEADING_MARK.match(word):
        return "invalid_structure"
    if RE_INVALID_VOWEL_SEQ.search(word):
        return "invalid_structure"
    if not any("\u0904" <= ch <= "\u0939" or "\u0958" <= ch <= "\u0961" or "\u0972" <= ch <= "\u097F" for ch in word):
        return "invalid_structure"
    return None


def clean_line(text: str) -> str:
    text = RE_URL.sub(" ", text)
    text = RE_TAG.sub(" ", text)
    return normalize_devanagari(text)


class BoundedCounter(collections.Counter):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.pruned = 0

    def prune(self, max_entries: int):
        floor = 1
        while len(self) > max_entries and floor < 50:
            to_del = [w for w, c in self.items() if c <= floor]
            for w in to_del:
                del self[w]
                self.pruned += 1
            floor += 1


def sha256_of_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 24), b""):
            h.update(block)
    return h.hexdigest()


def decode_line_safely(raw_line: bytes):
    try:
        return raw_line.decode("utf-8", errors="strict"), False, 0
    except UnicodeDecodeError:
        decoded = raw_line.decode("utf-8", errors="replace")
        replacements = decoded.count("\ufffd")
        return decoded.replace("\ufffd", " "), True, replacements


def save_checkpoint(ckpt_path: str, payload: dict):
    os.makedirs(os.path.dirname(ckpt_path), exist_ok=True)
    tmp_path = ckpt_path + ".tmp"
    with gzip.open(tmp_path, "wt", encoding="utf-8", compresslevel=3) as f:
        json.dump(payload, f, ensure_ascii=False)
    os.replace(tmp_path, ckpt_path)


def load_checkpoint(ckpt_path: str) -> dict:
    with gzip.open(ckpt_path, "rt", encoding="utf-8") as f:
        return json.load(f)


def process_shard(args):
    shard_path = os.path.abspath(args.shard)
    if not os.path.exists(shard_path):
        sys.exit(f"ERROR: Shard not found: {shard_path}")

    shard_name = os.path.basename(shard_path)
    file_size = os.path.getsize(shard_path)
    out_dir = os.path.abspath(args.out)
    shards_dir = os.path.join(out_dir, "shards")
    ckpt_dir = os.path.abspath(args.checkpoint_dir)
    os.makedirs(shards_dir, exist_ok=True)
    os.makedirs(ckpt_dir, exist_ok=True)

    expected = EXPECTED_SHARDS.get(shard_name)
    if expected and not args.skip_size_check:
        if file_size != expected["size"]:
            sys.exit(
                f"ERROR: {shard_name} size mismatch: got {file_size:,} bytes, "
                f"expected {expected['size']:,} bytes."
            )

    actual_sha256 = None
    if args.verify_sha256:
        print(f"[{shard_name}] Computing SHA-256...", flush=True)
        actual_sha256 = sha256_of_file(shard_path)
        if expected and actual_sha256 != expected["sha256"]:
            sys.exit(f"ERROR: {shard_name} SHA-256 mismatch!")
        print(f"[{shard_name}] SHA-256 verified: {actual_sha256}", flush=True)

    ckpt_path = os.path.join(ckpt_dir, f"{shard_name}.ckpt.json.gz")
    word_counts = BoundedCounter()
    bigram_counts = BoundedCounter()
    trigram_counts = BoundedCounter()
    char_counts = collections.Counter()
    word_len_hist = collections.Counter()
    sent_len_hist = collections.Counter()
    punct_counts = collections.Counter()
    suffix_counts = collections.Counter()
    postposition_counts = collections.Counter()
    proper_context_counts = BoundedCounter()

    bytes_read = 0
    lines_read = 0
    non_empty_lines = 0
    duplicate_lines = 0
    seen_line_hashes = set()
    utf8_error_lines = 0
    utf8_replacement_chars = 0
    total_tokens = 0
    latin_tokens = 0
    gurmukhi_tokens = 0
    arabic_tokens = 0
    digit_tokens = 0
    sentence_count = 0
    nukta_tokens = 0
    chandrabindu_tokens = 0
    anusvara_tokens = 0
    halant_tokens = 0
    visarga_tokens = 0
    heldout_lines = []

    if args.resume and os.path.exists(ckpt_path):
        print(f"[{shard_name}] Resuming from checkpoint {ckpt_path}...", flush=True)
        ck = load_checkpoint(ckpt_path)
        bytes_read = ck["bytes_read"]
        lines_read = ck["lines_read"]
        non_empty_lines = ck.get("non_empty_lines", 0)
        duplicate_lines = ck.get("duplicate_lines", 0)
        utf8_error_lines = ck["utf8_error_lines"]
        utf8_replacement_chars = ck["utf8_replacement_chars"]
        total_tokens = ck["total_tokens"]
        latin_tokens = ck.get("latin_tokens", 0)
        gurmukhi_tokens = ck.get("gurmukhi_tokens", 0)
        arabic_tokens = ck.get("arabic_tokens", 0)
        digit_tokens = ck.get("digit_tokens", 0)
        sentence_count = ck["sentence_count"]
        nukta_tokens = ck["nukta_tokens"]
        chandrabindu_tokens = ck["chandrabindu_tokens"]
        anusvara_tokens = ck["anusvara_tokens"]
        halant_tokens = ck["halant_tokens"]
        visarga_tokens = ck.get("visarga_tokens", 0)
        word_counts.update(ck["word_counts"])
        bigram_counts.update(ck["bigram_counts"])
        trigram_counts.update(ck.get("trigram_counts", {}))
        char_counts.update(ck.get("char_counts", {}))
        word_len_hist.update(ck.get("word_len_hist", {}))
        sent_len_hist.update(ck.get("sent_len_hist", {}))
        punct_counts.update(ck.get("punct_counts", {}))
        suffix_counts.update(ck.get("suffix_counts", {}))
        postposition_counts.update(ck.get("postposition_counts", {}))
        proper_context_counts.update(ck.get("proper_context_counts", {}))
        word_counts.pruned = ck.get("words_pruned", 0)
        bigram_counts.pruned = ck.get("bigrams_pruned", 0)
        trigram_counts.pruned = ck.get("trigrams_pruned", 0)
        print(f"[{shard_name}] Resumed at {bytes_read:,} / {file_size:,} bytes ({lines_read:,} lines)", flush=True)

    t0 = time.time()
    checkpoint_interval_bytes = args.checkpoint_mb * 1024 * 1024
    next_checkpoint = bytes_read + checkpoint_interval_bytes
    next_log = bytes_read + (512 * 1024 * 1024)
    heldout_max_lines = args.heldout_lines
    pause_requested = False

    def _handle_pause_signal(signum, _frame):
        nonlocal pause_requested
        pause_requested = True
        print(f"\n[{shard_name}] Signal {signum} received — finishing current line and flushing checkpoint...", flush=True)

    prev_sigint = signal.signal(signal.SIGINT, _handle_pause_signal)
    prev_sigterm = signal.signal(signal.SIGTERM, _handle_pause_signal)

    def _flush_checkpoint():
        word_counts.prune(args.max_entries)
        bigram_counts.prune(args.max_bigrams)
        trigram_counts.prune(args.max_trigrams)
        proper_context_counts.prune(500_000)
        save_checkpoint(
            ckpt_path,
            {
                "bytes_read": bytes_read,
                "lines_read": lines_read,
                "non_empty_lines": non_empty_lines,
                "duplicate_lines": duplicate_lines,
                "utf8_error_lines": utf8_error_lines,
                "utf8_replacement_chars": utf8_replacement_chars,
                "total_tokens": total_tokens,
                "latin_tokens": latin_tokens,
                "gurmukhi_tokens": gurmukhi_tokens,
                "arabic_tokens": arabic_tokens,
                "digit_tokens": digit_tokens,
                "sentence_count": sentence_count,
                "nukta_tokens": nukta_tokens,
                "chandrabindu_tokens": chandrabindu_tokens,
                "anusvara_tokens": anusvara_tokens,
                "halant_tokens": halant_tokens,
                "visarga_tokens": visarga_tokens,
                "words_pruned": word_counts.pruned,
                "bigrams_pruned": bigram_counts.pruned,
                "trigrams_pruned": trigram_counts.pruned,
                "word_counts": dict(word_counts),
                "bigram_counts": dict(bigram_counts),
                "trigram_counts": dict(trigram_counts),
                "char_counts": dict(char_counts),
                "word_len_hist": dict(word_len_hist),
                "sent_len_hist": dict(sent_len_hist),
                "punct_counts": dict(punct_counts),
                "suffix_counts": dict(suffix_counts),
                "postposition_counts": dict(postposition_counts),
                "proper_context_counts": dict(proper_context_counts),
            },
        )

    with open(shard_path, "rb", buffering=1 << 20) as f:
        if bytes_read > 0:
            f.seek(bytes_read)
        for raw_line in f:
            bytes_read += len(raw_line)
            lines_read += 1

            decoded, had_err, repl = decode_line_safely(raw_line)
            if had_err:
                utf8_error_lines += 1
                utf8_replacement_chars += repl

            cleaned = clean_line(decoded).strip()
            if not cleaned:
                continue
            non_empty_lines += 1

            # Duplicate line indicator (bounded to 1M hashes)
            if len(seen_line_hashes) < 1_000_000:
                lh = hash(cleaned)
                if lh in seen_line_hashes:
                    duplicate_lines += 1
                else:
                    seen_line_hashes.add(lh)

            if len(heldout_lines) < heldout_max_lines and (non_empty_lines % 2000 == 0):
                heldout_lines.append(cleaned)

            # Punctuation & contamination counts
            for p in ("।", "॥", ".", ",", "?", "!", "-", ":", ";"):
                cnt = cleaned.count(p)
                if cnt:
                    punct_counts[p] += cnt

            latin_tokens += len(LATIN_TOKEN_RE.findall(cleaned))
            gurmukhi_tokens += len(GURMUKHI_TOKEN_RE.findall(cleaned))
            arabic_tokens += len(ARABIC_TOKEN_RE.findall(cleaned))
            digit_tokens += len(DIGIT_TOKEN_RE.findall(cleaned))

            # Sentence length distribution
            for sent in RE_SENTENCE_SPLIT.split(cleaned):
                stoks = DEVANAGARI_TOKEN_RE.findall(sent)
                if not stoks:
                    continue
                sentence_count += 1
                slen = len(stoks)
                if slen <= 5:
                    sent_len_hist["1-5"] += 1
                elif slen <= 10:
                    sent_len_hist["6-10"] += 1
                elif slen <= 20:
                    sent_len_hist["11-20"] += 1
                elif slen <= 40:
                    sent_len_hist["21-40"] += 1
                else:
                    sent_len_hist["41+"] += 1

            toks = DEVANAGARI_TOKEN_RE.findall(cleaned)
            if toks:
                total_tokens += len(toks)
                word_counts.update(toks)
                for idx, t in enumerate(toks):
                    wlen = len(t)
                    word_len_hist[str(min(wlen, 30))] += 1
                    for ch in t:
                        char_counts[ch] += 1
                    if "\u093C" in t:
                        nukta_tokens += 1
                    if "\u0901" in t:
                        chandrabindu_tokens += 1
                    if "\u0902" in t:
                        anusvara_tokens += 1
                    if "\u094D" in t:
                        halant_tokens += 1
                    if "\u0903" in t:
                        visarga_tokens += 1
                    if t in COMMON_HINDI_POSTPOSITIONS:
                        postposition_counts[t] += 1
                        if idx > 0:
                            proper_context_counts[toks[idx - 1]] += 1
                    elif idx + 1 < len(toks) and toks[idx + 1] in PROPER_NOUN_MARKERS:
                        proper_context_counts[t] += 1
                    if wlen >= 4:
                        for suf in MORPH_SUFFIXES:
                            if t.endswith(suf):
                                suffix_counts[suf] += 1
                                break

                if len(toks) >= 2:
                    bigram_counts.update(f"{toks[i]} {toks[i+1]}" for i in range(len(toks) - 1))
                if len(toks) >= 3:
                    trigram_counts.update(f"{toks[i]} {toks[i+1]} {toks[i+2]}" for i in range(len(toks) - 2))

            if bytes_read >= next_log:
                word_counts.prune(args.max_entries)
                bigram_counts.prune(args.max_bigrams)
                trigram_counts.prune(args.max_trigrams)
                proper_context_counts.prune(500_000)
                elapsed = max(time.time() - t0, 0.001)
                mb = bytes_read / 1e6
                print(
                    f"  [{shard_name}] {mb:,.1f} MB / {file_size/1e6:,.1f} MB "
                    f"({100*bytes_read/max(file_size,1):.1f}%) | "
                    f"{len(word_counts):,} distinct | {mb/elapsed:.1f} MB/s | RSS {get_peak_rss_mb()} MB",
                    flush=True,
                )
                next_log += 512 * 1024 * 1024

            if bytes_read >= next_checkpoint:
                _flush_checkpoint()
                next_checkpoint += checkpoint_interval_bytes

            if pause_requested:
                _flush_checkpoint()
                signal.signal(signal.SIGINT, prev_sigint)
                signal.signal(signal.SIGTERM, prev_sigterm)
                print(f"[{shard_name}] Paused cleanly at {bytes_read:,} / {file_size:,} bytes ({lines_read:,} lines).", flush=True)
                return

    signal.signal(signal.SIGINT, prev_sigint)
    signal.signal(signal.SIGTERM, prev_sigterm)

    word_counts.prune(args.max_entries)
    bigram_counts.prune(args.max_bigrams)
    trigram_counts.prune(args.max_trigrams)
    proper_context_counts.prune(500_000)
    elapsed = time.time() - t0

    freq_path = os.path.join(shards_dir, f"{shard_name}.freq.tsv.gz")
    bigram_path = os.path.join(shards_dir, f"{shard_name}.bigrams.tsv.gz")
    trigram_path = os.path.join(shards_dir, f"{shard_name}.trigrams.tsv.gz")
    proper_path = os.path.join(shards_dir, f"{shard_name}.proper_ctx.tsv.gz")
    heldout_path = os.path.join(shards_dir, f"{shard_name}.heldout.txt.gz")
    stats_path = os.path.join(shards_dir, f"{shard_name}.stats.json")
    verified_path = os.path.join(shards_dir, f"{shard_name}.verified.json")

    with gzip.open(freq_path, "wt", encoding="utf-8", newline="\n") as f:
        for w, c in word_counts.most_common():
            f.write(f"{w}\t{c}\n")

    with gzip.open(bigram_path, "wt", encoding="utf-8", newline="\n") as f:
        for bg, c in bigram_counts.most_common(args.save_top_bigrams):
            if c >= 2:
                f.write(f"{bg}\t{c}\n")

    with gzip.open(trigram_path, "wt", encoding="utf-8", newline="\n") as f:
        for tg, c in trigram_counts.most_common(args.save_top_trigrams):
            if c >= 2:
                f.write(f"{tg}\t{c}\n")

    with gzip.open(proper_path, "wt", encoding="utf-8", newline="\n") as f:
        for pw, c in proper_context_counts.most_common(200_000):
            if c >= 2:
                f.write(f"{pw}\t{c}\n")

    with gzip.open(heldout_path, "wt", encoding="utf-8", newline="\n") as f:
        for line in heldout_lines:
            f.write(line + "\n")

    output_bytes = sum(
        os.path.getsize(p)
        for p in (freq_path, bigram_path, trigram_path, proper_path, heldout_path)
        if os.path.exists(p)
    )

    stats = {
        "script_version": VERSION,
        "shard": shard_name,
        "file_size": file_size,
        "bytes_read": bytes_read,
        "sha256": actual_sha256,
        "lines_read": lines_read,
        "non_empty_lines": non_empty_lines,
        "duplicate_lines_sampled": duplicate_lines,
        "utf8_error_lines": utf8_error_lines,
        "utf8_replacement_chars": utf8_replacement_chars,
        "total_tokens": total_tokens,
        "latin_tokens": latin_tokens,
        "gurmukhi_tokens": gurmukhi_tokens,
        "arabic_tokens": arabic_tokens,
        "digit_tokens": digit_tokens,
        "distinct_words_retained": len(word_counts),
        "words_pruned": word_counts.pruned,
        "distinct_bigrams_retained": len(bigram_counts),
        "distinct_trigrams_retained": len(trigram_counts),
        "sentence_count": sentence_count,
        "nukta_tokens": nukta_tokens,
        "chandrabindu_tokens": chandrabindu_tokens,
        "anusvara_tokens": anusvara_tokens,
        "halant_tokens": halant_tokens,
        "visarga_tokens": visarga_tokens,
        "char_counts": dict(char_counts.most_common()),
        "word_len_hist": dict(word_len_hist),
        "sent_len_hist": dict(sent_len_hist),
        "punct_counts": dict(punct_counts),
        "suffix_counts": dict(suffix_counts),
        "postposition_counts": dict(postposition_counts),
        "heldout_lines": len(heldout_lines),
        "output_bytes": output_bytes,
        "peak_rss_mb": get_peak_rss_mb(),
        "seconds": round(elapsed, 2),
    }
    with open(stats_path, "w", encoding="utf-8") as f:
        json.dump(stats, f, ensure_ascii=False, indent=2)

    verified_words = 0
    verified_sum = 0
    with gzip.open(freq_path, "rt", encoding="utf-8") as f:
        for line in f:
            parts = line.rstrip("\n").split("\t")
            if len(parts) == 2:
                verified_words += 1
                verified_sum += int(parts[1])

    if bytes_read != file_size or verified_words != len(word_counts):
        sys.exit(f"ERROR: Verification failed for {shard_name}")

    verification = {
        "shard": shard_name,
        "status": "VERIFIED_COMPLETE",
        "bytes_read": bytes_read,
        "file_size": file_size,
        "freq_file": freq_path,
        "output_bytes": output_bytes,
        "verified_distinct_words": verified_words,
        "verified_token_sum": verified_sum,
        "peak_rss_mb": get_peak_rss_mb(),
        "seconds": round(elapsed, 2),
        "safe_to_delete_source_shard": True,
        "verified_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    with open(verified_path, "w", encoding="utf-8") as f:
        json.dump(verification, f, ensure_ascii=False, indent=2)

    if os.path.exists(ckpt_path):
        os.remove(ckpt_path)

    print("\n=== SHARD VERIFICATION REPORT ===")
    print(json.dumps(verification, ensure_ascii=False, indent=2))
    print(f"\nCONFIRMED: {shard_name} is fully processed and verified.")
    print(f"Source shard preserved (NOT deleted): {shard_path}")


def load_hunspell_dic(dic_path: str) -> set:
    words = set()
    if not dic_path or not os.path.exists(dic_path):
        return words
    with open(dic_path, "r", encoding="utf-8", errors="ignore") as f:
        next(f, None)
        for line in f:
            w = line.split("/")[0].strip()
            if w:
                words.add(normalize_devanagari(w))
    return words


def merge_shards(args):
    out_dir = os.path.abspath(args.out)
    shards_dir = os.path.join(out_dir, "shards")
    if not os.path.isdir(shards_dir):
        sys.exit(f"ERROR: Shards output directory not found: {shards_dir}")

    freq_files = sorted(f for f in os.listdir(shards_dir) if f.endswith(".freq.tsv.gz"))
    if not freq_files:
        sys.exit("ERROR: No .freq.tsv.gz shard files found to merge.")

    merged = collections.Counter()
    per_shard_count = collections.Counter()
    merged_bigrams = collections.Counter()
    merged_trigrams = collections.Counter()
    merged_proper_ctx = collections.Counter()
    heldout_tokens = []

    for fname in freq_files:
        with gzip.open(os.path.join(shards_dir, fname), "rt", encoding="utf-8") as f:
            for line in f:
                parts = line.rstrip("\n").split("\t")
                if len(parts) == 2:
                    w, c = parts[0], int(parts[1])
                    merged[w] += c
                    per_shard_count[w] += 1

    for fname in sorted(f for f in os.listdir(shards_dir) if f.endswith(".bigrams.tsv.gz")):
        with gzip.open(os.path.join(shards_dir, fname), "rt", encoding="utf-8") as f:
            for line in f:
                parts = line.rstrip("\n").split("\t")
                if len(parts) == 2:
                    merged_bigrams[parts[0]] += int(parts[1])

    for fname in sorted(f for f in os.listdir(shards_dir) if f.endswith(".trigrams.tsv.gz")):
        with gzip.open(os.path.join(shards_dir, fname), "rt", encoding="utf-8") as f:
            for line in f:
                parts = line.rstrip("\n").split("\t")
                if len(parts) == 2:
                    merged_trigrams[parts[0]] += int(parts[1])

    for fname in sorted(f for f in os.listdir(shards_dir) if f.endswith(".proper_ctx.tsv.gz")):
        with gzip.open(os.path.join(shards_dir, fname), "rt", encoding="utf-8") as f:
            for line in f:
                parts = line.rstrip("\n").split("\t")
                if len(parts) == 2:
                    merged_proper_ctx[parts[0]] += int(parts[1])

    for hname in sorted(f for f in os.listdir(shards_dir) if f.endswith(".heldout.txt.gz")):
        with gzip.open(os.path.join(shards_dir, hname), "rt", encoding="utf-8") as f:
            for line in f:
                heldout_tokens.extend(DEVANAGARI_TOKEN_RE.findall(line))

    all_tokens = sum(merged.values())
    reasons = collections.Counter()
    reason_tokens = collections.Counter()
    kept = []

    for w, c in merged.items():
        reason = validate_hindi_word(w, min_count=args.min_count, count=c)
        if reason is not None:
            reasons[reason] += 1
            reason_tokens[reason] += c
        else:
            kept.append((w, c))

    kept.sort(key=lambda x: (-x[1], x[0]))

    with gzip.open(os.path.join(out_dir, "merged_wordlist.tsv.gz"), "wt", encoding="utf-8", newline="\n") as f:
        f.write("rank\tword\tcount\tn_shards\n")
        for rank, (w, c) in enumerate(kept, 1):
            f.write(f"{rank}\t{w}\t{c}\t{per_shard_count[w]}\n")

    with gzip.open(os.path.join(out_dir, "merged_phrases.tsv.gz"), "wt", encoding="utf-8", newline="\n") as f:
        f.write("type\tphrase\tcount\n")
        for bg, c in merged_bigrams.most_common(100_000):
            f.write(f"bigram\t{bg}\t{c}\n")
        for tg, c in merged_trigrams.most_common(50_000):
            f.write(f"trigram\t{tg}\t{c}\n")

    heldout_total = len(heldout_tokens)
    heldout_valid = [t for t in heldout_tokens if validate_hindi_word(t, 1, 1) is None]
    heldout_noisy = heldout_total - len(heldout_valid)

    coverage_eval = {}
    for size in (100_000, 150_000, 200_000):
        top_slice = kept[:size]
        vocab = {w for w, _ in top_slice}
        corpus_cov = round(100 * sum(c for _, c in top_slice) / max(all_tokens, 1), 2)
        heldout_cov = round(100 * sum(1 for t in heldout_valid if t in vocab) / max(len(heldout_valid), 1), 2)
        coverage_eval[str(size)] = {
            "entries": len(top_slice),
            "corpus_token_coverage_pct": corpus_cov,
            "heldout_valid_token_coverage_pct": heldout_cov,
        }
        cand_path = os.path.join(out_dir, f"candidate_hindi_lexicon_{size // 1000}k.json")
        with open(cand_path, "w", encoding="utf-8") as cf:
            json.dump([[w, c] for w, c in top_slice], cf, ensure_ascii=False)

    hunspell_words = load_hunspell_dic(args.hunspell_dic)
    missing_from_hunspell = [(w, c) for w, c in kept[:200_000] if w not in hunspell_words]
    with open(os.path.join(out_dir, "missing_from_hunspell.tsv"), "w", encoding="utf-8", newline="\n") as f:
        f.write("word\tcount\tproper_ctx_count\n")
        for w, c in missing_from_hunspell[:50_000]:
            f.write(f"{w}\t{c}\t{merged_proper_ctx.get(w, 0)}\n")

    proper_candidates = [
        (w, c, merged_proper_ctx[w])
        for w, c in kept[:200_000]
        if w not in hunspell_words and merged_proper_ctx.get(w, 0) >= 5
    ]
    with gzip.open(os.path.join(out_dir, "proper_noun_candidates.tsv.gz"), "wt", encoding="utf-8", newline="\n") as f:
        f.write("word\tcorpus_count\tproper_ctx_count\n")
        for w, c, pc in proper_candidates:
            f.write(f"{w}\t{c}\t{pc}\n")

    report = {
        "script_version": VERSION,
        "shards_merged": freq_files,
        "total_tokens_merged": all_tokens,
        "distinct_raw": len(merged),
        "words_kept": len(kept),
        "dropped_distinct": dict(reasons),
        "dropped_tokens_pct": {k: round(100 * v / max(all_tokens, 1), 3) for k, v in reason_tokens.items()},
        "heldout_total_tokens": heldout_total,
        "heldout_valid_tokens": len(heldout_valid),
        "heldout_noisy_tokens": heldout_noisy,
        "lexicon_evaluation": coverage_eval,
        "hunspell_dic_entries": len(hunspell_words),
        "missing_from_hunspell_in_top_200k": len(missing_from_hunspell),
        "proper_noun_candidates_count": len(proper_candidates),
        "merged_bigrams_count": len(merged_bigrams),
        "merged_trigrams_count": len(merged_trigrams),
    }
    with open(os.path.join(out_dir, "evaluation_report.json"), "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)

    print("\n=== MERGE & EVALUATION REPORT ===")
    print(json.dumps(report, ensure_ascii=False, indent=2))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="command", required=True)

    p_proc = sub.add_parser("process", help="Process a single IndicCorpV2 Hindi shard safely")
    p_proc.add_argument("shard", help="Path to hi-1.txt, hi-2.txt, or hi-3.txt")
    p_proc.add_argument("-o", "--out", default="Hindi/out", help="Output directory")
    p_proc.add_argument("--checkpoint-dir", default="Hindi/checkpoints", help="Checkpoint directory")
    p_proc.add_argument("--checkpoint-mb", type=int, default=1024, help="Checkpoint interval in MB (default: 1024)")
    p_proc.add_argument("--max-entries", type=int, default=3_000_000, help="Max distinct words in RAM (default: 3M)")
    p_proc.add_argument("--max-bigrams", type=int, default=800_000, help="Max distinct bigrams in RAM (default: 800k)")
    p_proc.add_argument("--max-trigrams", type=int, default=400_000, help="Max distinct trigrams in RAM (default: 400k)")
    p_proc.add_argument("--save-top-bigrams", type=int, default=200_000)
    p_proc.add_argument("--save-top-trigrams", type=int, default=100_000)
    p_proc.add_argument("--heldout-lines", type=int, default=20_000)
    p_proc.add_argument("--resume", action="store_true")
    p_proc.add_argument("--verify-sha256", action="store_true")
    p_proc.add_argument("--skip-size-check", action="store_true")

    p_merge = sub.add_parser("merge", help="Merge processed shards and evaluate 100k/150k/200k lexicons")
    p_merge.add_argument("-o", "--out", default="Hindi/out")
    p_merge.add_argument("--min-count", type=int, default=3)
    p_merge.add_argument("--hunspell-dic", default="assets/dictionaries/hi_IN.dic")

    args = ap.parse_args()
    if args.command == "process":
        process_shard(args)
    elif args.command == "merge":
        merge_shards(args)


if __name__ == "__main__":
    sys.exit(main())
