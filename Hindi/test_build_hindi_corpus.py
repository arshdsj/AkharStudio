#!/usr/bin/env python3
"""test_build_hindi_corpus.py - Unit & integration tests for build_hindi_corpus.py."""
import gzip
import json
import os
import sys
import tempfile
import unittest
from types import SimpleNamespace

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_hindi_corpus as hc


class TestHindiCorpusPipeline(unittest.TestCase):

    def test_devanagari_normalization_and_validation(self):
        # Non-canonical mark orders
        self.assertEqual(hc.normalize_devanagari("क\u0902\u093E"), "क\u093E\u0902")
        self.assertEqual(hc.normalize_devanagari("ज\u093E\u093C"), "ज़\u093E")

        # Valid Hindi words
        for w in ["नमस्ते", "हिन्दी", "ज़िंदगी", "ख़ुशी", "प्रकार", "संयुक्ताक्षर", "न", "व"]:
            self.assertIsNone(hc.validate_hindi_word(w, min_count=1, count=10), f"Rejected valid word: {w}")

        # Rejected malformed tokens
        for bad in ["\u093E", "\u094Dक", "अ\u093E", "क\u093E\u093F", "क"]:
            self.assertIsNotNone(hc.validate_hindi_word(bad, min_count=1, count=10), f"Accepted malformed: {bad}")

    def test_malformed_utf8_and_url_cleaning(self):
        raw = b"\xe0\xa4\xa8\xe0\xa4\xae\xe0\xa4\xb8\xe0\xa5\x8d\xe0\xa4\xa4\xe0\xa5\x87 \xff\xfe https://example.com/test <br> \xe0\xa4\xad\xe0\xa4\xbe\xe0\xa4\xb0\xe0\xa4\xa4\n"
        decoded, had_err, repl = hc.decode_line_safely(raw)
        self.assertTrue(had_err)
        self.assertGreaterEqual(repl, 1)
        cleaned = hc.clean_line(decoded)
        self.assertNotIn("https://", cleaned)
        self.assertNotIn("<br>", cleaned)
        self.assertIn("नमस्ते", cleaned)
        self.assertIn("भारत", cleaned)

    def test_shard_process_merge_and_source_preservation(self):
        with tempfile.TemporaryDirectory() as tmp:
            shard1 = os.path.join(tmp, "hi-1.txt")
            shard2 = os.path.join(tmp, "hi-2.txt")
            out_dir = os.path.join(tmp, "out")
            ckpt_dir = os.path.join(tmp, "ckpt")

            with open(shard1, "wb") as f:
                f.write(("नमस्ते भारत। ज़िंदगी बहुत अच्छी है।\n" * 5).encode("utf-8"))
                f.write(b"bad \xff\xfe bytes \xe0\xa4\x95\xe0\xa4\xbf\xe0\xa4\xa4\xe0\xa4\xbe\xe0\xa4\xac\n")
            with open(shard2, "wb") as f:
                f.write(("भारत महान है। नयाशब्द यहाँ है।\n" * 4).encode("utf-8"))

            for sp in (shard1, shard2):
                args = SimpleNamespace(
                    shard=sp, out=out_dir, checkpoint_dir=ckpt_dir,
                    checkpoint_mb=10, max_entries=100000, max_bigrams=50000, max_trigrams=25000,
                    save_top_bigrams=1000, save_top_trigrams=500, heldout_lines=100, resume=False,
                    verify_sha256=False, skip_size_check=True,
                )
                hc.process_shard(args)
                # Source shard MUST NOT be deleted
                self.assertTrue(os.path.exists(sp))

            v1 = os.path.join(out_dir, "shards", "hi-1.txt.verified.json")
            self.assertTrue(os.path.exists(v1))
            with open(v1, "r", encoding="utf-8") as f:
                vdata = json.load(f)
            self.assertEqual(vdata["status"], "VERIFIED_COMPLETE")
            self.assertTrue(vdata["safe_to_delete_source_shard"])

            # Merge
            merge_args = SimpleNamespace(
                out=out_dir, min_count=2,
                hunspell_dic=os.path.join(os.path.dirname(os.path.dirname(__file__)), "assets", "dictionaries", "hi_IN.dic"),
            )
            hc.merge_shards(merge_args)
            report_path = os.path.join(out_dir, "evaluation_report.json")
            self.assertTrue(os.path.exists(report_path))
            with open(report_path, "r", encoding="utf-8") as f:
                rep = json.load(f)
            self.assertGreater(rep["total_tokens_merged"], 0)
            self.assertIn("100000", rep["lexicon_evaluation"])

    def test_checkpoint_resume_equivalence(self):
        with tempfile.TemporaryDirectory() as tmp:
            shard = os.path.join(tmp, "hi-1.txt")
            lines = [("नमस्ते भारत। यह परीक्षण है।\n").encode("utf-8") for _ in range(100)]
            with open(shard, "wb") as f:
                f.writelines(lines)

            # Simulate a mid-file checkpoint at line 40
            mid_offset = sum(len(l) for l in lines[:40])
            ckpt_dir = os.path.join(tmp, "ckpt")
            ckpt_path = os.path.join(ckpt_dir, "hi-1.txt.ckpt.json.gz")
            hc.save_checkpoint(ckpt_path, {
                "bytes_read": mid_offset,
                "lines_read": 40,
                "utf8_error_lines": 0,
                "utf8_replacement_chars": 0,
                "total_tokens": 200,
                "sentence_count": 80,
                "danda_count": 80,
                "double_danda_count": 0,
                "nukta_tokens": 0,
                "chandrabindu_tokens": 0,
                "anusvara_tokens": 0,
                "halant_tokens": 40,
                "word_counts": {"नमस्ते": 40, "भारत": 40, "यह": 40, "परीक्षण": 40, "है": 40},
                "bigram_counts": {},
            })

            out_dir = os.path.join(tmp, "out")
            args = SimpleNamespace(
                shard=shard, out=out_dir, checkpoint_dir=ckpt_dir,
                checkpoint_mb=10, max_entries=100000, max_bigrams=50000, max_trigrams=25000,
                save_top_bigrams=1000, save_top_trigrams=500, heldout_lines=100, resume=True,
                verify_sha256=False, skip_size_check=True,
            )
            hc.process_shard(args)

            with gzip.open(os.path.join(out_dir, "shards", "hi-1.txt.freq.tsv.gz"), "rt", encoding="utf-8") as f:
                freq = dict(line.strip().split("\t") for line in f)
            self.assertEqual(int(freq["नमस्ते"]), 100)
            self.assertEqual(int(freq["भारत"]), 100)
            self.assertFalse(os.path.exists(ckpt_path))


if __name__ == "__main__":
    unittest.main()
