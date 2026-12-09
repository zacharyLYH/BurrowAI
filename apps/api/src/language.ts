// Script, not language: enough to catch an answer written in another alphabet,
// or one corrupted by a keyboard switch, without shipping a language detector.
const ANY_LETTER = /\p{L}/gu;
const LATIN_LETTER = /\p{Script=Latin}/gu;
const CYRILLIC_LETTER = /\p{Script=Cyrillic}/gu;

const letterCount = (text: string, letters: RegExp) => text.match(letters)?.length ?? 0;

// A word holding both Latin and Cyrillic letters is a keyboard slip, not a word.
const mixedScriptWord = (text: string) =>
  text
    .split(/\s+/)
    .find((word) => letterCount(word, LATIN_LETTER) > 0 && letterCount(word, CYRILLIC_LETTER) > 0);

// Mostly another alphabet: more than half the letters are not Latin.
const isMostlyNonLatin = (text: string) => {
  const letters = letterCount(text, ANY_LETTER);
  return letters > 0 && letterCount(text, LATIN_LETTER) * 2 < letters;
};

// The answer speaks the question's language. An answer in another alphabet is
// drift, not a translation the reader asked for.
export const languageErrors = (field: string, value: string, askText: string): string[] => {
  if (mixedScriptWord(value)) return [`${field} mixes Latin and Cyrillic letters`];
  return isMostlyNonLatin(value) && !isMostlyNonLatin(askText)
    ? [`${field} must be written in the language of the question`]
    : [];
};
