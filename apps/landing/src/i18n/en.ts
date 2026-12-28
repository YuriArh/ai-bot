import { BOT_HANDLE } from "../links";
import type { Texts } from "./texts";

export const en: Texts = {
  title: "Echo — what your chat decided and where it was said",
  description: "Echo remembers what your work chat agreed on and answers questions about it.",
  logo: "echo",
  nav: { how: "How it works", storage: "What I keep", openBot: "Open in Telegram" },
  addToGroup: "Add to a group",
  noAdminRights: "No admin rights needed",
  hero: {
    title: "What your chat decided\u00a0— and\u00a0where it was said",
    lead: "Echo remembers what your work chat agreed on and answers questions about it.",
  },
  sample: {
    member: "Kate",
    question: "so when is the release, and who is testing?",
    echo: "Echo",
    answerStart: "The release moved to",
    answerDate: "Tuesday, January\u00a014",
    answerEnd: "Mark made the call, Sarah is testing.",
    quoteAuthor: "Mark",
    quoteDate: "Jan 9",
    quote: "Let's move the release to Tuesday the 14th",
  },
  skills: {
    kicker: "What Echo does",
    title: "No more scrolling through the chat",
    find: {
      title: "I'll find it",
      text: "A decision, a deadline or a link from the chat since the day you added me",
    },
    quote: { title: "I'll quote it", text: "I back up my answer with a quote from the chat" },
    remember: {
      title: "I'll remember",
      text: "Decisions, tasks and who is responsible for what, no commands or tags",
    },
  },
  how: {
    kicker: "How it works",
    title: "Three steps, no setup",
    steps: [
      { title: "Add me to a group", text: "One button, no admin rights needed" },
      { title: "Chat as usual", text: "I quietly remember what you agree on" },
      { title: "Ask me", text: `Type ${BOT_HANDLE} and your question` },
    ],
  },
  storage: {
    kicker: "What I keep",
    title: "Your chat stays yours",
    facts: [
      {
        title: "I remember from the day I join",
        text: "I don't read or import older messages",
      },
      {
        title: "Models don't train on your chat",
        text: "Providers neither store nor use your messages",
      },
      { title: "Remove me and the data goes too", text: "7 days after I leave the group" },
      { title: "No admin rights needed", text: "I read and reply like a regular member" },
    ],
  },
  cta: {
    verb: "Add",
    nameStem: "Ech",
    nameLastLetter: "o",
    rest: "to your\u00a0work\u00a0chat",
    limit: "100 questions per group per month",
  },
  mainButtonHint: "No admin rights needed · 100 questions per group a month",
};
