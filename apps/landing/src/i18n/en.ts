import { BOT_HANDLE } from "../links";
import type { Texts } from "./texts";

export const en: Texts = {
  title: "AI bot for Telegram groups: what your chat decided — Echo",
  description:
    "Echo remembers decisions, tasks and deadlines from the day you add it to a Telegram group, and answers with a quote, author and date.",
  logo: "echo",
  nav: { how: "How it works", storage: "What I keep", openBot: "Open in Telegram" },
  addToGroup: "Add to a group",
  addToGroupHint: "No commands, no setup",
  hero: {
    title: "What your chat decided\u00a0— and\u00a0who said it",
    lead: "Echo is an AI bot for Telegram groups. Ask what you agreed on, and it answers with a\u00a0quote, author\u00a0and\u00a0date.",
  },
  sample: {
    member: "Kate",
    question: "so when is the release, and who is testing?",
    echo: "Echo",
    answerStart: "The release moved to",
    answerDate: "Thursday, January\u00a014",
    answerEnd: "Mark made the call, Sarah is testing.",
    quoteAuthor: "Mark",
    quoteDate: "Jan 9",
    quote: "Let's move the release to Thursday the 14th, Sarah is testing",
  },
  skills: {
    kicker: "What Echo does",
    title: "No more scrolling through the chat",
    find: {
      title: "I'll find it",
      text: "A decision, a deadline or a link from the chat since the day you added me",
    },
    quote: { title: "I'll quote it", text: "I show who said it and when" },
    remember: {
      title: "I'll remember",
      text: "Decisions, tasks and who is responsible for what, no commands or tags",
    },
  },
  how: {
    kicker: "How it works",
    title: "Three steps, no setup",
    steps: [
      { title: "Add me to a group", text: "Tap the button and pick a group" },
      { title: "Chat as usual", text: "I save messages so I can answer later" },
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
        text: "Model providers don't store your messages or train on them",
      },
      { title: "Remove me and the data goes too", text: "7 days after I leave the group" },
      {
        title: "I keep text for 12 months",
        text: "Messages that decisions rest on stay longer",
      },
    ],
  },
  cta: {
    verb: "Add",
    nameStem: "Ech",
    nameLastLetter: "o",
    rest: "to\u00a0your\u00a0chat",
    text: "I'll quote who said it and when",
  },
};
