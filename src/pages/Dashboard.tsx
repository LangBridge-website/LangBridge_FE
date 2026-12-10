import React, { useMemo, useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useUser } from '../contexts/UserContext';
import { roleLevelToRole } from '../utils/hasAccess';
import { UserRole } from '../types/user';
import { Card } from '../components/Card';
import { Button } from '../components/Button';
import { Document, DashboardData } from '../types/dashboard';
import { documentApi, DashboardDocumentCardResponse } from '../services/documentApi';
import { translationWorkApi } from '../services/translationWorkApi';
import { ReviewResponse } from '../services/reviewApi';
import { categoryApi } from '../services/categoryApi';
import { formatLastModifiedDate } from '../utils/dateUtils';
import { CreationKrPublishButton } from '../components/CreationKrPublishButton';
import { colors } from '../constants/designTokens';

function categoryLabel(categoryId: number | undefined, categoryMap: Map<number, string>): string {
  if (categoryId == null) return '미분류';
  const key = Number(categoryId);
  return categoryMap.has(key) ? categoryMap.get(key)! : `카테고리 ${categoryId}`;
}

function mapDashboardCard(
  card: DashboardDocumentCardResponse,
  categoryMap: Map<number, string>,
  options?: { progress?: number },
): Document {
  return {
    id: card.id,
    title: card.title,
    categoryId: card.categoryId,
    category: categoryLabel(card.categoryId, categoryMap),
    estimatedVolume: card.estimatedLength ? `약 ${card.estimatedLength}자` : undefined,
    lastModified: card.displayAt
      ? formatLastModifiedDate(card.displayAt)
      : card.updatedAt
        ? formatLastModifiedDate(card.updatedAt)
        : undefined,
    progress: options?.progress,
    translator: card.translatorName,
    documentStatus: card.documentStatus,
    approvedReviewId: card.approvedReviewId,
    publishedUrl: card.publishedUrl,
    publishStatus: card.publishStatus,
    publishError: card.publishError,
  };
}

function remapDashboardCategories(data: DashboardData, categoryMap: Map<number, string>): DashboardData {
  const remap = (doc: Document): Document => ({
    ...doc,
    category: categoryLabel(doc.categoryId, categoryMap),
  });
  return {
    ...data,
    pendingDocuments: data.pendingDocuments.map(remap),
    workingDocuments: data.workingDocuments.map(remap),
    latestReviewDocument: data.latestReviewDocument ? remap(data.latestReviewDocument) : undefined,
    approvedDocuments: data.approvedDocuments?.map(remap),
    rejectedDocuments: data.rejectedDocuments?.map(remap),
  };
}

const Dashboard: React.FC = () => {
  const navigate = useNavigate();
  const { user } = useUser();
  const [data, setData] = useState<DashboardData>({
    pendingDocuments: [],
    workingDocuments: [],
    approvedDocuments: [],
    rejectedDocuments: [],
  });
  const [loading, setLoading] = useState(true);
  const [startingDocId, setStartingDocId] = useState<number | null>(null);
  const [categoryMap, setCategoryMap] = useState<Map<number, string>>(new Map());
  const [favoriteStatus, setFavoriteStatus] = useState<Map<number, boolean>>(new Map());

  const userRole = useMemo(() => {
    if (!user) return null;
    return roleLevelToRole(user.roleLevel);
  }, [user]);

  const handleToggleFavorite = async (docId: number, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      const isFavorite = favoriteStatus.get(docId) || false;
      if (isFavorite) {
        await documentApi.removeFavorite(docId);
        setFavoriteStatus(prev => {
          const newMap = new Map(prev);
          newMap.set(docId, false);
          return newMap;
        });
      } else {
        await documentApi.addFavorite(docId);
        setFavoriteStatus(prev => {
          const newMap = new Map(prev);
          newMap.set(docId, true);
          return newMap;
        });
      }
    } catch (error) {
      console.error('찜 상태 변경 실패:', error);
      alert('찜 상태를 변경하는데 실패했습니다.');
    }
  };

  const handleApprovedPublishSuccess = (docId: number, response: ReviewResponse) => {
    setData((prev) => ({
      ...prev,
      approvedDocuments: prev.approvedDocuments?.map((d) =>
        d.id === docId
          ? {
              ...d,
              documentStatus: response.publishStatus === 'SUCCESS' ? 'PUBLISHED' : d.documentStatus,
              publishStatus: response.publishStatus,
              publishedUrl: response.publishedUrl,
              publishError: response.publishError,
            }
          : d,
      ),
    }));
  };

  const handleResumeDocument = (docId: number) => {
    navigate(`/translations/${docId}/work`, {
      state: { from: '/dashboard' },
    });
  };

  const handleQuickStartDocument = async (doc: Document) => {
    if (startingDocId != null) return;
    setStartingDocId(doc.id);
    try {
      // 이미 내가 진행 중인 복사본이 있으면 중복 생성하지 않고 바로 이어하기
      const myCopy = await documentApi.getMyCopyBySourceId(doc.id);
      if (myCopy && myCopy.status === 'IN_TRANSLATION') {
        navigate(`/translations/${myCopy.id}/work`, {
          state: { from: '/dashboard' },
        });
        return;
      }
      const created = await translationWorkApi.startTranslation(doc.id);
      navigate(`/translations/${created.id}/work`, {
        state: { from: '/dashboard' },
      });
    } catch (err: any) {
      if (err?.response?.status === 409) {
        try {
          const myCopy = await documentApi.getMyCopyBySourceId(doc.id);
          if (myCopy) {
            navigate(`/translations/${myCopy.id}/work`, {
              state: { from: '/dashboard' },
            });
            return;
          }
        } catch {
          // fallback to alert
        }
      }
      const msg =
        err?.response?.data?.message ||
        err?.message ||
        '번역 시작에 실패했습니다.';
      alert(msg);
    } finally {
      setStartingDocId(null);
    }
  };

  const isAdmin = useMemo(() => {
    return userRole === UserRole.SUPER_ADMIN || userRole === UserRole.ADMIN;
  }, [userRole]);

  // 카테고리 목록과 대시보드 데이터를 동시 로드 (카테고리 이름 매핑 레이스 컨디션 방지)
  useEffect(() => {
    let cancelled = false;
    const loadDashboardData = async () => {
      try {
        setLoading(true);
        const [categoryList, summary] = await Promise.all([
          categoryApi.getAllCategories().catch((err) => {
            console.error('카테고리 목록 로드 실패:', err);
            return [];
          }),
          documentApi.getDashboardSummary(),
        ]);
        if (cancelled) return;

        const resolvedCategoryMap = new Map<number, string>();
        categoryList.forEach((cat) => {
          resolvedCategoryMap.set(Number(cat.id), cat.name);
        });
        setCategoryMap(resolvedCategoryMap);

        setData({
          pendingDocuments: summary.pendingDocuments.map((card) =>
            mapDashboardCard(card, resolvedCategoryMap, { progress: 0 }),
          ),
          workingDocuments: summary.workingDocuments.map((card) =>
            mapDashboardCard(card, resolvedCategoryMap),
          ),
          reviewPendingCount: summary.reviewPendingCount,
          latestReviewDocument: summary.latestReviewDocument
            ? mapDashboardCard(summary.latestReviewDocument, resolvedCategoryMap)
            : undefined,
          approvedDocuments: summary.approvedDocuments?.map((card) =>
            mapDashboardCard(card, resolvedCategoryMap),
          ),
          rejectedDocuments: summary.rejectedDocuments?.map((card) =>
            mapDashboardCard(card, resolvedCategoryMap),
          ),
        });
      } catch (error) {
        console.error('대시보드 데이터 로드 실패:', error);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    loadDashboardData();
    return () => {
      cancelled = true;
    };
  }, [user?.id, isAdmin]);

  // 찜 상태 로드 (일괄 API 1회)
  useEffect(() => {
    const loadFavoriteStatus = async () => {
      const allDocIds = [
        ...data.pendingDocuments.map(d => d.id),
        ...data.workingDocuments.map(d => d.id),
        ...(data.approvedDocuments || []).map(d => d.id),
        ...(data.rejectedDocuments || []).map(d => d.id),
        ...(data.latestReviewDocument ? [data.latestReviewDocument.id] : []),
      ];
      if (allDocIds.length === 0) {
        setFavoriteStatus(new Map());
        return;
      }
      try {
        const favoriteIds = await documentApi.getFavoriteBulkStatus(allDocIds);
        const favoriteSet = new Set(favoriteIds);
        const favoriteMap = new Map<number, boolean>();
        for (const docId of allDocIds) {
          favoriteMap.set(docId, favoriteSet.has(docId));
        }
        setFavoriteStatus(favoriteMap);
      } catch (error) {
        console.error('찜 상태 로드 실패:', error);
      }
    };
    if (data.pendingDocuments.length > 0 || data.workingDocuments.length > 0) {
      loadFavoriteStatus();
    }
  }, [data]);

  return (
    <div
      className="p-8"
      style={{
        backgroundColor: colors.primaryBackground,
        minHeight: '100vh',
      }}
    >
      <div className="max-w-7xl mx-auto">
        {/* 상단 원클릭 바로 시작 배너 */}
        {!loading && (data.workingDocuments.length > 0 || data.pendingDocuments.length > 0) && (
          <div
            style={{
              marginBottom: '20px',
              padding: '18px 22px',
              borderRadius: '12px',
              backgroundColor: '#FFFFFF',
              border: `1px solid ${colors.border}`,
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '16px',
              flexWrap: 'wrap',
              boxShadow: '0 2px 8px rgba(0,0,0,0.04)',
            }}
          >
            <div style={{ flex: 1, minWidth: '240px' }}>
              <div
                style={{
                  fontSize: '12px',
                  fontWeight: 600,
                  color: '#4B5563',
                  marginBottom: '4px',
                }}
              >
                {data.workingDocuments.length > 0
                  ? '가장 최근에 작업하던 문서'
                  : '바로 시작할 수 있는 미번역 문서'}
              </div>
              <div
                style={{
                  fontSize: '16px',
                  fontWeight: 600,
                  color: '#111827',
                  marginBottom: '4px',
                }}
              >
                {data.workingDocuments.length > 0
                  ? data.workingDocuments[0].title
                  : data.pendingDocuments[0].title}
              </div>
              <div style={{ fontSize: '12px', color: colors.secondaryText }}>
                {data.workingDocuments.length > 0
                  ? `${data.workingDocuments[0].category}${data.workingDocuments[0].lastModified ? ` · 마지막 수정 ${data.workingDocuments[0].lastModified}` : ''}`
                  : `${data.pendingDocuments[0].category}${data.pendingDocuments[0].estimatedVolume ? ` · ${data.pendingDocuments[0].estimatedVolume}` : ''}`}
              </div>
            </div>
            <div style={{ display: 'flex', gap: '8px', flexShrink: 0 }}>
              {data.workingDocuments.length > 0 ? (
                <Button
                  variant="primary"
                  onClick={() => handleResumeDocument(data.workingDocuments[0].id)}
                  style={{ fontSize: '13px', padding: '10px 18px', fontWeight: 600 }}
                >
                  바로 이어서 번역하기 →
                </Button>
              ) : (
                <Button
                  variant="primary"
                  disabled={startingDocId === data.pendingDocuments[0].id}
                  onClick={() => handleQuickStartDocument(data.pendingDocuments[0])}
                  style={{ fontSize: '13px', padding: '10px 18px', fontWeight: 600 }}
                >
                  {startingDocId === data.pendingDocuments[0].id
                    ? '준비 중...'
                    : '이 문서 바로 번역 시작 →'}
                </Button>
              )}
            </div>
          </div>
        )}

        {/* 2열 그리드 (데스크톱), 1열 스택 (모바일) */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* 카드 1: 내가 작업 중인 문서 (최우선) */}
          <Card priority="primary">
            <div className="space-y-4">
              <div>
                <h2
                  style={{
                    fontSize: '14px',
                    fontWeight: 600,
                    color: '#000000',
                    fontFamily: 'system-ui, Pretendard, sans-serif',
                    marginBottom: '4px',
                  }}
                >
                  내가 작업 중인 문서
                </h2>
                <p
                  style={{
                    fontSize: '12px',
                    color: '#696969',
                    fontFamily: 'system-ui, Pretendard, sans-serif',
                  }}
                >
                  {data.workingDocuments.length > 0
                    ? `진행 중인 문서 ${data.workingDocuments.length}건 · 클릭해서 바로 이어서 번역하세요`
                    : '번역 중인 문서가 생기면 이곳에서 바로 이어할 수 있습니다'}
                </p>
              </div>

              {data.workingDocuments.length > 0 ? (
                <div className="space-y-3">
                  {data.workingDocuments.slice(0, 4).map((doc) => (
                    <div
                      key={doc.id}
                      onClick={() => handleResumeDocument(doc.id)}
                      style={{
                        padding: '12px',
                        border: `1px solid ${colors.border}`,
                        borderRadius: '8px',
                        backgroundColor: '#F8F9FA',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '12px',
                        cursor: 'pointer',
                      }}
                    >
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div
                          style={{
                            fontSize: '13px',
                            color: '#000000',
                            fontFamily: 'system-ui, Pretendard, sans-serif',
                            fontWeight: 500,
                            marginBottom: '4px',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '6px',
                          }}
                        >
                          <button
                            type="button"
                            onClick={(e) => handleToggleFavorite(doc.id, e)}
                            style={{
                              background: 'none',
                              border: 'none',
                              cursor: 'pointer',
                              padding: '2px',
                              display: 'flex',
                              alignItems: 'center',
                              fontSize: '15px',
                              color: (favoriteStatus.get(doc.id) || false) ? '#FFD700' : '#C0C0C0',
                              transition: 'color 0.2s',
                              flexShrink: 0,
                            }}
                            title={(favoriteStatus.get(doc.id) || false) ? '찜 해제' : '찜 추가'}
                          >
                            {(favoriteStatus.get(doc.id) || false) ? '★' : '☆'}
                          </button>
                          <span
                            style={{
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                            title={doc.title}
                          >
                            {doc.title}
                          </span>
                        </div>
                        <div
                          style={{
                            fontSize: '12px',
                            color: '#696969',
                            fontFamily: 'system-ui, Pretendard, sans-serif',
                          }}
                        >
                          {doc.category}
                          {doc.lastModified ? ` · ${doc.lastModified}` : ''}
                        </div>
                      </div>
                      <Button
                        variant="primary"
                        onClick={(e) => {
                          if (e) e.stopPropagation();
                          handleResumeDocument(doc.id);
                        }}
                        style={{ fontSize: '12px', padding: '6px 12px', flexShrink: 0 }}
                      >
                        이어하기
                      </Button>
                    </div>
                  ))}
                </div>
              ) : (
                <div
                  style={{
                    fontSize: '13px',
                    color: '#696969',
                    fontFamily: 'system-ui, Pretendard, sans-serif',
                    padding: '20px 0',
                  }}
                >
                  현재 작업 중인 문서가 없습니다. 오른쪽에서 새 문서를 시작해 보세요!
                </div>
              )}

              <Button
                variant="secondary"
                onClick={() => navigate('/translations/working')}
                className="w-full"
              >
                내가 작업 중인 문서 전체 보기
              </Button>
            </div>
          </Card>

          {/* 카드 2: 지금 번역이 필요한 문서 */}
          <Card priority="normal">
            <div className="space-y-4">
              <div>
                <h2
                  style={{
                    fontSize: '14px',
                    fontWeight: 600,
                    color: '#000000',
                    fontFamily: 'system-ui, Pretendard, sans-serif',
                    marginBottom: '4px',
                  }}
                >
                  지금 번역이 필요한 문서
                </h2>
                <p
                  style={{
                    fontSize: '12px',
                    color: '#696969',
                    fontFamily: 'system-ui, Pretendard, sans-serif',
                  }}
                >
                  즉시 참여 가능한 미번역 문서입니다 · 버튼 한 번으로 바로 시작하세요
                </p>
              </div>

              {data.pendingDocuments.length > 0 ? (
                <div className="space-y-3">
                  {data.pendingDocuments.slice(0, 4).map((doc) => (
                    <div
                      key={doc.id}
                      style={{
                        padding: '12px',
                        border: `1px solid ${colors.border}`,
                        borderRadius: '8px',
                        backgroundColor: '#F8F9FA',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '12px',
                      }}
                    >
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div
                          style={{
                            fontSize: '13px',
                            color: '#000000',
                            fontFamily: 'system-ui, Pretendard, sans-serif',
                            fontWeight: 500,
                            marginBottom: '4px',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                          title={doc.title}
                        >
                          {doc.title}
                        </div>
                        <div
                          style={{
                            fontSize: '12px',
                            color: '#696969',
                            fontFamily: 'system-ui, Pretendard, sans-serif',
                          }}
                        >
                          {doc.category}
                          {doc.estimatedVolume ? ` · ${doc.estimatedVolume}` : ''}
                        </div>
                      </div>
                      <Button
                        variant="primary"
                        disabled={startingDocId === doc.id}
                        onClick={() => handleQuickStartDocument(doc)}
                        style={{ fontSize: '12px', padding: '6px 12px', flexShrink: 0 }}
                      >
                        {startingDocId === doc.id ? '시작 중...' : '번역 시작'}
                      </Button>
                    </div>
                  ))}
                </div>
              ) : (
                <div
                  style={{
                    fontSize: '13px',
                    color: '#696969',
                    fontFamily: 'system-ui, Pretendard, sans-serif',
                    padding: '20px 0',
                  }}
                >
                  현재 번역이 필요한 문서가 없습니다
                </div>
              )}

              <Button
                variant="secondary"
                onClick={() => navigate('/translations/pending')}
                className="w-full"
              >
                번역 목록 전체 보기
              </Button>
            </div>
          </Card>

          {/* 카드 3: 검토 대기 문서 (관리자만) */}
          {isAdmin && (
            <Card priority="normal">
              <div className="space-y-4">
                <div>
                  <h2
                    style={{
                      fontSize: '14px',
                      fontWeight: 600,
                      color: '#000000',
                      fontFamily: 'system-ui, Pretendard, sans-serif',
                      marginBottom: '4px',
                    }}
                  >
                    검토 대기 문서
                  </h2>
                  <p
                    style={{
                      fontSize: '12px',
                      color: '#696969',
                      fontFamily: 'system-ui, Pretendard, sans-serif',
                    }}
                  >
                    대기 개수: {data.reviewPendingCount || 0}개
                  </p>
                </div>

                {data.latestReviewDocument ? (
                  <div
                    style={{
                      padding: '12px',
                      border: `1px solid ${colors.border}`,
                      borderRadius: '8px',
                      backgroundColor: '#F8F9FA',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'flex-start',
                    }}
                  >
                    <div style={{ flex: 1 }}>
                      <div
                        style={{
                          fontSize: '13px',
                          color: '#000000',
                          fontFamily: 'system-ui, Pretendard, sans-serif',
                          fontWeight: 500,
                          marginBottom: '4px',
                        }}
                      >
                        {data.latestReviewDocument.title}
                      </div>
                      <div
                        style={{
                          fontSize: '12px',
                          color: '#696969',
                          fontFamily: 'system-ui, Pretendard, sans-serif',
                        }}
                      >
                        {data.latestReviewDocument.category}
                      </div>
                    </div>
                    {data.latestReviewDocument.translator && (
                      <div
                        style={{
                          fontSize: '12px',
                          color: '#696969',
                          fontFamily: 'system-ui, Pretendard, sans-serif',
                          marginLeft: '12px',
                          flexShrink: 0,
                          textAlign: 'right',
                        }}
                      >
                        {data.latestReviewDocument.translator}
                      </div>
                    )}
                  </div>
                ) : (
                  <div
                    style={{
                      fontSize: '13px',
                      color: '#696969',
                      fontFamily: 'system-ui, Pretendard, sans-serif',
                      padding: '20px 0',
                    }}
                  >
                    검토 대기 문서가 없습니다
                  </div>
                )}

                <Button
                  variant="primary"
                  onClick={() => navigate('/reviews')}
                  className="w-full"
                >
                  검토하러 가기
                </Button>
              </div>
            </Card>
          )}

          {/* 카드 4: 승인된 문서 (관리자만) */}
          {isAdmin && (
            <Card priority="normal">
              <div className="space-y-4">
                <div>
                  <h2
                    style={{
                      fontSize: '14px',
                      fontWeight: 600,
                      color: '#000000',
                      fontFamily: 'system-ui, Pretendard, sans-serif',
                      marginBottom: '4px',
                    }}
                  >
                    승인된 문서
                  </h2>
                  <p
                    style={{
                      fontSize: '12px',
                      color: '#696969',
                      fontFamily: 'system-ui, Pretendard, sans-serif',
                    }}
                  >
                    최근 승인된 번역 문서입니다
                  </p>
                </div>

                {data.approvedDocuments && data.approvedDocuments.length > 0 ? (
                  <div className="space-y-3">
                    {data.approvedDocuments.map((doc) => (
                      <div
                        key={doc.id}
                        style={{
                          padding: '12px',
                          border: `1px solid ${colors.border}`,
                          borderRadius: '8px',
                          backgroundColor: '#F8F9FA',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'flex-start',
                          gap: '12px',
                        }}
                      >
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div
                            style={{
                              fontSize: '13px',
                              color: '#000000',
                              fontFamily: 'system-ui, Pretendard, sans-serif',
                              fontWeight: 500,
                              marginBottom: '4px',
                            }}
                          >
                            {doc.title}
                          </div>
                          <div
                            style={{
                              fontSize: '12px',
                              color: '#696969',
                              fontFamily: 'system-ui, Pretendard, sans-serif',
                            }}
                          >
                            {doc.category}
                          </div>
                        </div>
                        <div
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'flex-end',
                            gap: '6px',
                            flexShrink: 0,
                          }}
                        >
                          {doc.lastModified && (
                            <div
                              style={{
                                fontSize: '12px',
                                color: '#696969',
                                fontFamily: 'system-ui, Pretendard, sans-serif',
                                textAlign: 'right',
                              }}
                            >
                              {doc.lastModified}
                            </div>
                          )}
                          {doc.approvedReviewId && (
                            <CreationKrPublishButton
                              reviewId={doc.approvedReviewId}
                              categoryId={doc.categoryId}
                              documentTitle={doc.title}
                              publishStatus={doc.publishStatus}
                              publishedUrl={doc.publishedUrl}
                              publishError={doc.publishError}
                              documentStatus={doc.documentStatus}
                              compact
                              onSuccess={(response) => handleApprovedPublishSuccess(doc.id, response)}
                            />
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div
                    style={{
                      fontSize: '13px',
                      color: '#696969',
                      fontFamily: 'system-ui, Pretendard, sans-serif',
                      padding: '20px 0',
                    }}
                  >
                    승인된 문서가 없습니다
                  </div>
                )}

                <Button
                  variant="primary"
                  onClick={() => navigate('/publish')}
                  className="w-full"
                >
                  게시 페이지로 이동
                </Button>
              </div>
            </Card>
          )}

          {/* 카드 5: 반려된 문서 (관리자만) */}
          {isAdmin && (
            <Card priority="normal">
              <div className="space-y-4">
                <div>
                  <h2
                    style={{
                      fontSize: '14px',
                      fontWeight: 600,
                      color: '#000000',
                      fontFamily: 'system-ui, Pretendard, sans-serif',
                      marginBottom: '4px',
                    }}
                  >
                    반려된 문서
                  </h2>
                  <p
                    style={{
                      fontSize: '12px',
                      color: '#696969',
                      fontFamily: 'system-ui, Pretendard, sans-serif',
                    }}
                  >
                    최근 반려된 번역 문서입니다
                  </p>
                </div>

                {data.rejectedDocuments && data.rejectedDocuments.length > 0 ? (
                  <div className="space-y-3">
                    {data.rejectedDocuments.map((doc) => (
                      <div
                        key={doc.id}
                        style={{
                          padding: '12px',
                          border: `1px solid ${colors.border}`,
                          borderRadius: '8px',
                          backgroundColor: '#F8F9FA',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'flex-start',
                        }}
                      >
                        <div style={{ flex: 1 }}>
                          <div
                            style={{
                              fontSize: '13px',
                              color: '#000000',
                              fontFamily: 'system-ui, Pretendard, sans-serif',
                              fontWeight: 500,
                              marginBottom: '4px',
                            }}
                          >
                            {doc.title}
                          </div>
                          <div
                            style={{
                              fontSize: '12px',
                              color: '#696969',
                              fontFamily: 'system-ui, Pretendard, sans-serif',
                            }}
                          >
                            {doc.category}
                          </div>
                        </div>
                        {doc.lastModified && (
                          <div
                            style={{
                              fontSize: '12px',
                              color: '#696969',
                              fontFamily: 'system-ui, Pretendard, sans-serif',
                              marginLeft: '12px',
                              flexShrink: 0,
                              textAlign: 'right',
                            }}
                          >
                            {doc.lastModified}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div
                    style={{
                      fontSize: '13px',
                      color: '#696969',
                      fontFamily: 'system-ui, Pretendard, sans-serif',
                      padding: '20px 0',
                    }}
                  >
                    반려된 문서가 없습니다
                  </div>
                )}

                <Button
                  variant="primary"
                  onClick={() => {
                    navigate('/reviews');
                  }}
                  className="w-full"
                >
                  반려된 문서 보기
                </Button>
              </div>
            </Card>
          )}

          {/* 카드 6: 번역 가이드 / 용어집 */}
          <Card priority="secondary">
            <div className="space-y-4">
              <div>
                <h2
                  style={{
                    fontSize: '14px',
                    fontWeight: 600,
                    color: '#000000',
                    fontFamily: 'system-ui, Pretendard, sans-serif',
                    marginBottom: '4px',
                  }}
                >
                  번역 가이드 / 용어집
                </h2>
                <p
                  style={{
                    fontSize: '12px',
                    color: '#696969',
                    fontFamily: 'system-ui, Pretendard, sans-serif',
                  }}
                >
                  번역 작업 시 참고할 용어집을 확인하세요
                </p>
              </div>

              <div className="space-y-2">
                <Button
                  variant="primary"
                  onClick={() => navigate('/translation-guide')}
                  className="w-full"
                >
                  번역 가이드
                </Button>
                <Button
                  variant="primary"
                  onClick={() => navigate('/glossary')}
                  className="w-full"
                >
                  용어집 열기
                </Button>
              </div>
            </div>
          </Card>
        </div>
        
      </div>
    </div>
  );
};

export default Dashboard;



