import apiClient from './api';

export interface MyActivitySummary {
  inTranslationCount: number;
  pendingReviewCount: number;
  completedCount: number;
  rejectedCount: number;
  totalCompletedChars: number;
  totalMemosCount: number;
  totalCommentsCount: number;
  totalInquiriesCount: number;
}

export interface MyActivityCategoryStat {
  categoryId?: number;
  categoryName: string;
  count: number;
  completedCount: number;
  totalChars: number;
}

export interface MyActivityTranslationItem {
  documentId: number;
  sourceDocumentId?: number;
  title: string;
  categoryId?: number;
  categoryName: string;
  status: string;
  estimatedLength?: number;
  createdAt?: string;
  updatedAt?: string;
  latestReviewStatus?: string;
  reviewComment?: string;
  reviewerName?: string;
  reviewedAt?: string;
  publishedUrl?: string;
  publishedAt?: string;
  publishStatus?: string;
  hasMemo: boolean;
}

export interface MyActivityTimelineItem {
  type:
    | 'STARTED'
    | 'SUBMITTED_REVIEW'
    | 'APPROVED'
    | 'REJECTED'
    | 'PUBLISHED'
    | 'MEMO'
    | 'COMMENT'
    | 'INQUIRY';
  title: string;
  description: string;
  targetId: number;
  targetType: 'DOCUMENT' | 'INQUIRY';
  createdAt?: string;
}

export interface MyActivityMemoItem {
  id: number;
  documentId: number;
  documentTitle: string;
  memo: string;
  terms?: string;
  createdAt?: string;
}

export interface MyActivityCommentItem {
  id: number;
  documentId: number;
  documentTitle: string;
  content: string;
  createdAt?: string;
}

export interface MyActivityInquiryItem {
  id: number;
  title: string;
  replyCount: number;
  answered: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface MyActivityResponse {
  summary: MyActivitySummary;
  categoryStats: MyActivityCategoryStat[];
  translations: MyActivityTranslationItem[];
  timeline: MyActivityTimelineItem[];
  memos: MyActivityMemoItem[];
  comments: MyActivityCommentItem[];
  inquiries: MyActivityInquiryItem[];
}

export const activityApi = {
  getMyActivity: async (): Promise<MyActivityResponse> => {
    const response = await apiClient.get<MyActivityResponse>('/users/me/activity');
    return response.data;
  },
};
