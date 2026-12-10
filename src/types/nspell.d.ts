declare module 'nspell' {
  interface NSpell {
    correct(word: string): boolean;
    suggest(word: string): string[];
    add(word: string, model?: string): NSpell;
    remove(word: string): NSpell;
    personal(dic: string | Buffer): NSpell;
  }

  function nspell(aff: string | Buffer, dic?: string | Buffer): NSpell;
  export = nspell;
}
