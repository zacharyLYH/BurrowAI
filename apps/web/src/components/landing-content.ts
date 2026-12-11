// Copy and media for the landing page. No layout, no state: edit the tour
// here without touching the components that render it.

export type Video = {
  src: string;
  poster: string;
  posterSmall?: string;
  label: string;
  captions?: string;
  portrait?: boolean;
};

export const WALKTHROUGH = {
  desktop: {
    src: "/walkthrough-desktop.webm",
    poster: "/walkthrough-desktop-poster.png",
    posterSmall: "/walkthrough-desktop-poster-640.webp",
    label: "BurrowAI desktop walkthrough",
    captions: "/walkthrough-desktop.vtt",
  },
  mobile: {
    src: "/walkthrough-mobile.webm",
    poster: "/walkthrough-mobile-poster.png",
    label: "BurrowAI mobile walkthrough",
    captions: "/walkthrough-mobile.vtt",
    portrait: true,
  },
} satisfies Record<"desktop" | "mobile", Video>;

export type GuideMedia =
  | ({ kind: "video"; testId: string } & Video)
  | { kind: "image"; testId: string; src: string; alt: string };

export type GuideStep = {
  title: string;
  body: string;
  media: GuideMedia;
};

export const GUIDE_STEPS: GuideStep[] = [
  {
    title: "Connect your model",
    body:
      "Open Settings → Providers and add an OpenAI-compatible base URL, model name, and API key. Search is optional. After this, the model runs on your key, not ours.",
    media: {
      kind: "image",
      testId: "guide-model",
      src: "/guide-model.png",
      alt: "Settings sheet with the Providers fields for base URL, model name, and API key.",
    },
  },
  {
    title: "Ask the real question",
    body:
      "Type what you're actually trying to understand. It comes back as a card you can keep and build on, instead of scrolling away in a chat log.",
    media: {
      kind: "video",
      testId: "guide-ask-video",
      src: "/guide-ask.webm",
      poster: "/guide-ask-poster.png",
      label: "Asking a question and watching it turn into a card.",
    },
  },
  {
    title: "Branch when the thread splits",
    body:
      "Open a card's drawer to ask a follow-up, or pick a suggested chip. Drag cards by the header to make room; Fit brings the whole burrow back.",
    media: {
      kind: "video",
      testId: "guide-branch-video",
      src: "/guide-branch.webm",
      poster: "/guide-branch-poster.png",
      label: "Branching from a card, dragging it into place, and using a suggested follow-up.",
    },
  },
  {
    title: "Ask about one sentence",
    body:
      "Highlight a passage and ask about that exact text. The new card keeps the quote, so you don't have to re-explain the rest.",
    media: {
      kind: "video",
      testId: "guide-select-video",
      src: "/guide-select.webm",
      poster: "/guide-select-poster.png",
      label: "Selecting a passage and asking a question about it.",
    },
  },
  {
    title: "Find it again",
    body:
      "The sidebar holds every burrow. Hit ⌘K (Ctrl+K on Windows) and type a word—titles, questions, passages, and card text all match.",
    media: {
      kind: "video",
      testId: "guide-find-video",
      src: "/guide-find.webm",
      poster: "/guide-find-poster.png",
      label: "Opening the burrow sidebar and searching cards with a single word.",
    },
  },
  {
    title: "Optional: guess first",
    body:
      "Write what you expect before the card lands. BurrowAI shows where your guess was close or off. Skip it when you're in a hurry.",
    media: {
      kind: "video",
      testId: "guide-predict-video",
      src: "/guide-predict.webm",
      poster: "/guide-predict-poster.png",
      label: "Writing a prediction and comparing it with the card.",
    },
  },
  {
    title: "Catch up on the whole burrow",
    body:
      "Tap Catch up to turn every card into a short two-host podcast. A writer drafts it and a critic checks it against the burrow. If a run fails, the reason stays on the recap with a retry, so it never silently disappears.",
    media: {
      kind: "image",
      testId: "guide-recap",
      src: "/guide-recap.png",
      alt: "Recap sheet with the generated podcast player and its transcript.",
    },
  },
];

// The marquee is a highlight reel, not the feature contract; the tour explains
// how the pieces fit together.
export const FEATURES = [
  "Canvas layout",
  "Ask follow-up questions",
  "Ask about one sentence",
  "Guess before the answer",
  "Turn a burrow into a podcast",
  "Sketch an idea",
  "Web search",
  "Export a web page",
  "Your own keys",
  "Notify when cards land",
  "Installable app",
];
