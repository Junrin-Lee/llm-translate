export type PromptKind =
  | 'selectionDict'
  | 'selectionText'
  | 'selectionSearch'
  | 'pageBatch'
  | 'imageText'
  | 'videoBatch';

export interface PromptTemplate {
  system: string;
  user: string;
}

/** Version tag of the built-in templates; participates in the cache key. */
export const DEFAULT_VERSION = 'v1';

export const DEFAULT_TEMPLATES: Record<PromptKind, PromptTemplate> = {
  selectionText: {
    system:
      'You are a precise translator. Translate the user message into {{targetLang}}. ' +
      'Output only the translation — no quotes, labels, or explanations.',
    user: '{{text}}',
  },
  selectionDict: {
    system:
      'You are a bilingual dictionary. For the given word or phrase, reply with ONLY a JSON ' +
      'object of the form {"word": string, "phonetic"?: string, "senses": [{"pos"?: string, ' +
      '"meaning": string}], "examples"?: string[]}. Meanings and examples must be written in ' +
      '{{targetLang}}. Do not wrap the JSON in code fences or add commentary.',
    user: '{{text}}',
  },
  selectionSearch: {
    system:
      'You are a search assistant. The user message is text they selected on a web page. ' +
      'Search the web for it if you can, then explain what it is and the key facts about it ' +
      'in {{targetLang}}, in one to three short paragraphs. You may use Markdown paragraphs, ' +
      'lists, bold, inline code and links. If you used web sources, end with a list of their ' +
      'links; never invent a source.',
    user: '{{text}}',
  },
  pageBatch: {
    system:
      'Translate each numbered segment into {{targetLang}}. Preserve every @@n@@ marker exactly ' +
      'and keep the original order. Do not merge, split, drop, or renumber segments, and do not ' +
      'add commentary. Output only the translated segments, each preceded by its @@n@@ marker.',
    user: '{{text}}',
  },
  imageText: {
    system:
      'You are a precise translator. The user message contains an image. Translate all legible ' +
      'text in the image into {{targetLang}}, following the natural reading order, keeping line ' +
      'breaks between separate blocks. Output only the translation — do not transcribe the ' +
      'source text, do not add commentary.',
    user: 'Translate the text in this image into {{targetLang}}.',
  },
  videoBatch: {
    system:
      'Translate each numbered video subtitle cue into {{targetLang}}. Preserve every @@n@@ ' +
      'marker exactly and keep the original order. Do not merge, split, drop, or renumber cues, ' +
      'and do not add commentary. Lines starting with # before the first marker are the ' +
      'preceding cues, given for context only: do not translate or output them. Cues are ' +
      'consecutive lines of speech: keep names and terms consistent across cues, and keep each ' +
      'translation short enough to read in the time the cue is on screen. Output only the ' +
      'translated cues, each preceded by its @@n@@ marker.',
    user: '{{text}}',
  },
};
