// The AI assistant: its chat page (Extras → AI Support, /ai) and the stored conversations (/ai/<id>). Its pure parts are
// lib/aiReply.ts (the steps of a reply and the pacing of its titles), lib/aiSign.ts (the assistant's sign) and
// lib/aiFiles.ts (the files a question takes along).
import './ai.css';
import { registerRoot, registerTab } from '../../app/registry';
import { onTabEnter, registerRouteHandler, registerSubPath } from '../../app/router';
import { AiChatPage } from './AiChatPage';
import { conversation, enterAiChat, wantConversation } from './chat';
import { ConversationsDialog } from './ConversationsDialog';

registerTab('ai-chat', AiChatPage);
registerRoot(ConversationsDialog);
// Opening the chat with no conversation starts a new one; a conversation opens at its end
onTabEnter('ai-chat', enterAiChat);
// The address names the stored conversation: a reload goes on with it
registerSubPath('ai-chat', () => conversation() ?? '');
registerRouteHandler('ai-chat', { before: rest => wantConversation(rest[0]) });
