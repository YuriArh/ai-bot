import { en } from "./en";
import { ru } from "./ru";

export type Locale = "en" | "ru";

interface Item {
  title: string;
  text: string;
}

export interface Texts {
  title: string;
  description: string;
  logo: string;
  nav: { how: string; storage: string; openBot: string };
  addToGroup: string;
  noAdminRights: string;
  hero: { title: string; lead: string };
  sample: {
    member: string;
    question: string;
    echo: string;
    answerStart: string;
    answerDate: string;
    answerEnd: string;
    quoteAuthor: string;
    quoteDate: string;
    quote: string;
  };
  skills: { kicker: string; title: string; find: Item; quote: Item; remember: Item };
  how: { kicker: string; title: string; steps: Item[] };
  storage: { kicker: string; title: string; facts: Item[] };
  cta: { verb: string; nameStem: string; nameLastLetter: string; rest: string; limit: string };
  mainButtonHint: string;
}

export const TEXTS: Record<Locale, Texts> = { en, ru };

export const PATHS: Record<Locale, string> = { en: "/", ru: "/ru/" };
