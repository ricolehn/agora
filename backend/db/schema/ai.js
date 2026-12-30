// The AI assistant's conversations (DRAGON BONE CATACOMBS): each belongs to one person and is only ever shown to them.
// Titles, texts and file names are encrypted with a key per conversation (per file for its name) that is derived from
// the record's id and the instance's ai-secret in the data folder. The files themselves lie in the folder ai-files.
const { text, integer, moment, select, link, automaticTimes } = require('./fields');

const MESSAGE_ROLES = ['user', 'assistant'];
const FILE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
// An encrypted text is up to a third longer than its UTF-8; the longest answers have several hundred thousand characters
const SEALED_MAX = 4000000;

const collections = [
  {
    name: 'ai_conversations',
    description: 'Conversations with the AI assistant. Only the person themselves sees them; they delete them, or the account\'s deletion does.',
    fields: [
      link('user', 'users', 'The person who talks to the assistant.', { required: true, cascadeDelete: true }),
      text('title', 'The beginning of the first question (encrypted; empty: it was only a picture).'),
      moment('lastMessageAt', 'When the newest answer came: the newest conversation stands on top.'),
      ...automaticTimes()
    ],
    indexes: ['CREATE INDEX idx_ai_conversations_user ON ai_conversations (user, lastMessageAt)']
  },
  {
    name: 'ai_messages',
    description: 'The questions and answers of a conversation, stored together once an answer is complete. Deleted with the conversation.',
    fields: [
      link('conversation', 'ai_conversations', 'The conversation.', { required: true, cascadeDelete: true }),
      integer('position', 'The place in the conversation, counted from 1.'),
      select('role', MESSAGE_ROLES, 'Who wrote it: user (the person) or assistant (the AI).'),
      text('text', 'The message (encrypted; empty: a question that is only a picture).', { max: SEALED_MAX }),
      ...automaticTimes()
    ],
    indexes: ['CREATE INDEX idx_ai_messages_conversation ON ai_messages (conversation, position)']
  },
  {
    name: 'ai_files',
    description: 'Pictures and PDFs people attach to a question. Deleted with the message; one that was never sent goes after a day.',
    fields: [
      link('user', 'users', 'The person who attached it: nobody else can open it.', { required: true, cascadeDelete: true }),
      link('message', 'ai_messages', 'The question it was sent with (empty: not sent yet).', { cascadeDelete: true }),
      integer('position', 'The place among the files of its question, counted from 1 (0: not sent yet).'),
      text('name', 'The name of the file (encrypted).'),
      select('type', FILE_TYPES, 'What the file is, read from its content.'),
      integer('size', 'Its size in bytes.'),
      text('file', 'The random name it is stored under in the folder ai-files.'),
      ...automaticTimes()
    ],
    indexes: [
      'CREATE INDEX idx_ai_files_message ON ai_files (message)',
      'CREATE INDEX idx_ai_files_user ON ai_files (user)'
    ]
  }
];

module.exports = { collections, views: [], MESSAGE_ROLES, FILE_TYPES };
