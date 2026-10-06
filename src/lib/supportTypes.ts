export type SupportUserType = "driver" | "passenger";
export type SupportStatus = "open" | "in_progress" | "resolved" | "closed";
export type SupportPriority = "low" | "medium" | "high" | "urgent";
export type SupportCategory = "fare_dispute" | "trip_delay" | "vehicle_condition" | "app_issue" | "mta_dispatch" | "account_access" | "documents" | "safety" | "other";
export interface SupportAttachment {
  id: string;
  fileName: string;
  mimeType: string;
  size: number;
  fileType?: string;
  sizeBytes?: number;
}
export interface SupportLocation {
  latitude: number;
  longitude: number;
  label?: string;
  accuracyMeters?: number;
  capturedAt?: string;
}
export interface SupportMessage {
  id: string;
  sequence: number;
  senderName: string;
  senderRole: "user" | "driver" | "support_agent";
  content: string;
  timestamp: string;
  isInternalNote: boolean;
  clientMessageId?: string;
  attachments: SupportAttachment[];
  location?: SupportLocation;
}
export interface SupportChat {
  id: string;
  ticketNumber: string;
  userType: SupportUserType;
  userId: string;
  userName: string;
  userContact: string;
  subject: string;
  category: SupportCategory;
  classificationMethod: "first_message_rules";
  priority: SupportPriority;
  status: SupportStatus;
  assignedTo: string;
  relatedOrderId?: string;
  createdAt: string;
  updatedAt: string;
  lastMessage: string;
  unreadBySupport: number;
  unreadByClient: number;
  messages: SupportMessage[];
  hasMoreMessages: boolean;
}
export interface NewSupportChat {
  userType: SupportUserType;
  userId: string;
  userName: string;
  userContact?: string;
  message: string;
  relatedOrderId?: string;
  requestId?: string;
  attachments?: SupportAttachment[];
  location?: SupportLocation;
}
export interface SupportReply {
  content: string;
  isInternalNote?: boolean;
  clientMessageId?: string;
  attachmentIds?: string[];
  location?: SupportLocation;
}