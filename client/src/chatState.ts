/**
 * איזו שיחת צ'אט פתוחה כרגע על המסך. ה-Shell משתמש בזה כדי לא להקפיץ התראה על הודעה
 * בשיחה שהמשתמש כבר מסתכל עליה (חלון בפוקוס ולשונית גלויה).
 */
let activeChatId: string | null = null;
export const setActiveChat = (id: string | null) => { activeChatId = id; };
export const getActiveChat = () => activeChatId;

/** האם המשתמש רואה עכשיו בפועל את השיחה */
export const isViewingChat = (id: string) =>
  activeChatId === id && document.visibilityState === 'visible' && document.hasFocus();

export interface ChatMember { id: string; name: string; active: boolean }
export interface ChatConversation {
  id: string; kind: 'DM' | 'GROUP'; name: string; otherId: string | null; createdBy: string; createdAt: string; lastMessageAt: string;
  members: ChatMember[];
  lastMessage: { authorId: string; authorName: string; body: string; kind: 'TEXT' | 'SYSTEM'; files: number; deletedFiles: number; createdAt: string } | null;
  unread: number;
}
export interface ChatMessage {
  id: string; conversationId: string; authorId: string; authorName: string; kind: 'TEXT' | 'SYSTEM'; body: string; createdAt: string;
  attachments: { id: string; name: string; size: number; inline: boolean; createdAt: string }[];
  /** כמה קבצים נמחקו מההודעה אחרי שנשלחה */
  deletedFiles: number;
  /** מגיע רק באירוע socket: שם הקבוצה (בשיחה אישית null) וסוג השיחה, לטובת ההתראה */
  conversationName?: string | null; conversationKind?: 'DM' | 'GROUP';
}
