import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Download,
  ExternalLink,
  FileText,
  Clock,
  MessageSquare,
  HelpCircle,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import {
  activityApi,
  MyActivityResponse,
  MyActivityTranslationItem,
} from '../services/activityApi';
import { colors } from '../constants/designTokens';
import { Button } from '../components/Button';
import { StatusBadge } from '../components/StatusBadge';
import { DocumentState } from '../types/translation';
import { formatLastModifiedDate } from '../utils/dateUtils';

type ActivityTab = 'translations' | 'timeline' | 'notes' | 'inquiries';
type TranslationFilter = 'ALL' | 'IN_TRANSLATION' | 'PENDING_REVIEW' | 'COMPLETED' | 'REJECTED';

function getMonthKey(dateStr?: string): string | null {
  if (!dateStr) return null;
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return null;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function formatMonthLabel(key: string): string {
  const [y, m] = key.split('-');
  return `${y}년 ${Number(m)}월`;
}

function classifyTranslation(item: MyActivityTranslationItem): Exclude<TranslationFilter, 'ALL'> {
  if (item.status === 'APPROVED' || item.status === 'PUBLISHED') return 'COMPLETED';
  if (item.status === 'PENDING_REVIEW') return 'PENDING_REVIEW';
  if (item.latestReviewStatus === 'REJECTED') return 'REJECTED';
  return 'IN_TRANSLATION';
}

const TIMELINE_META: Record<
  string,
  { label: string; bg: string; color: string }
> = {
  STARTED: { label: '번역 시작', bg: '#EFF6FF', color: '#1D4ED8' },
  SUBMITTED_REVIEW: { label: '검토 요청', bg: '#F3E8FF', color: '#7E22CE' },
  APPROVED: { label: '승인 완료', bg: '#ECFDF5', color: '#047857' },
  PUBLISHED: { label: '게시 완료', bg: '#F0FDFA', color: '#0F766E' },
  REJECTED: { label: '반려됨', bg: '#FEF2F2', color: '#B91C1C' },
  MEMO: { label: '작업 메모', bg: '#FFFBEB', color: '#B45309' },
  COMMENT: { label: '문서 채팅', bg: '#F3F4F6', color: '#374151' },
  INQUIRY: { label: '문의 작성', bg: '#EEF2FF', color: '#4338CA' },
};

const MyActivity: React.FC = () => {
  const navigate = useNavigate();
  const [activity, setActivity] = useState<MyActivityResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<ActivityTab>('translations');
  const [statusFilter, setStatusFilter] = useState<TranslationFilter>('ALL');
  const [selectedMonth, setSelectedMonth] = useState<string>('ALL');

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        setLoading(true);
        setError(null);
        const data = await activityApi.getMyActivity();
        if (!cancelled) setActivity(data);
      } catch (err: any) {
        if (!cancelled) {
          console.error('내 활동 조회 실패:', err);
          setError(
            err?.response?.data?.message ||
              '내 활동 정보를 불러오는데 실패했습니다.',
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, []);

  const monthOptions = useMemo(() => {
    if (!activity) return [];
    const set = new Set<string>();
    for (const item of activity.translations) {
      const k = getMonthKey(item.updatedAt || item.createdAt);
      if (k) set.add(k);
    }
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [activity]);

  const filteredTranslations = useMemo(() => {
    if (!activity) return [];
    return activity.translations.filter((item) => {
      if (statusFilter !== 'ALL' && classifyTranslation(item) !== statusFilter) {
        return false;
      }
      if (selectedMonth !== 'ALL') {
        const k = getMonthKey(item.updatedAt || item.createdAt);
        if (k !== selectedMonth) return false;
      }
      return true;
    });
  }, [activity, statusFilter, selectedMonth]);

  const totalCategoryCount = useMemo(() => {
    if (!activity) return 0;
    return activity.categoryStats.reduce((sum, c) => sum + c.count, 0);
  }, [activity]);

  const handleExportCsv = () => {
    const rows = filteredTranslations;
    if (rows.length === 0) {
      alert('내보낼 번역 기록이 없습니다.');
      return;
    }
    const escapeCell = (v: string | number | undefined | null) => {
      const s = v == null ? '' : String(v);
      return `"${s.replace(/"/g, '""')}"`;
    };
    const header = [
      '문서 제목',
      '카테고리',
      '상태',
      '예상 분량(자)',
      '최근 수정일',
      '게시 URL',
    ];
    const lines = [
      header.map(escapeCell).join(','),
      ...rows.map((r) =>
        [
          r.title,
          r.categoryName,
          r.status,
          r.estimatedLength ?? '',
          r.updatedAt ? formatLastModifiedDate(r.updatedAt) : '',
          r.publishedUrl ?? '',
        ]
          .map(escapeCell)
          .join(','),
      ),
    ];
    const bom = '\uFEFF';
    const blob = new Blob([bom + lines.join('\r\n')], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `langbridge-my-activity-${selectedMonth === 'ALL' ? 'all' : selectedMonth}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  if (loading) {
    return (
      <div
        style={{
          padding: '48px 24px',
          backgroundColor: colors.primaryBackground,
          minHeight: '100vh',
          textAlign: 'center',
          color: colors.secondaryText,
          fontSize: '14px',
        }}
      >
        내 활동 정보를 불러오는 중입니다...
      </div>
    );
  }

  if (error || !activity) {
    return (
      <div
        style={{
          padding: '32px 24px',
          backgroundColor: colors.primaryBackground,
          minHeight: '100vh',
        }}
      >
        <div
          style={{
            maxWidth: '960px',
            margin: '0 auto',
            padding: '20px',
            borderRadius: '8px',
            backgroundColor: colors.surface,
            border: `1px solid ${colors.border}`,
            color: colors.primaryText,
            fontSize: '13px',
          }}
        >
          {error || '내 활동 정보를 불러올 수 없습니다.'}
        </div>
      </div>
    );
  }

  const { summary, categoryStats, timeline, memos, comments, inquiries } = activity;

  return (
    <div
      style={{
        padding: '24px 28px',
        backgroundColor: colors.primaryBackground,
        minHeight: '100vh',
      }}
    >
      <div style={{ maxWidth: '1200px', margin: '0 auto' }}>
        {/* 헤더 */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-end',
            gap: '12px',
            marginBottom: '20px',
            flexWrap: 'wrap',
          }}
        >
          <div>
            <h1
              style={{
                fontSize: '20px',
                fontWeight: 700,
                color: '#111827',
                marginBottom: '4px',
              }}
            >
              내 활동
            </h1>
            <p style={{ fontSize: '13px', color: colors.secondaryText, margin: 0 }}>
              내가 진행했거나 완료한 번역 문서, 검토 결과, 작성한 메모와 문의를 한곳에서 확인할 수 있습니다.
            </p>
          </div>
          <Button
            variant="secondary"
            onClick={handleExportCsv}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              fontSize: '12px',
              padding: '7px 12px',
            }}
          >
            <Download size={14} />
            번역 기록 CSV 내보내기
          </Button>
        </div>

        {/* 상단 요약 카드 4칸 */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
            gap: '14px',
            marginBottom: '20px',
          }}
        >
          {[
            {
              label: '번역 중',
              value: `${summary.inTranslationCount}건`,
              sub: '현재 진행 중인 문서',
              accent: '#C2410C',
              filter: 'IN_TRANSLATION' as TranslationFilter,
            },
            {
              label: '검토 대기',
              value: `${summary.pendingReviewCount}건`,
              sub: '관리자 검토를 기다리는 문서',
              accent: '#6D28D9',
              filter: 'PENDING_REVIEW' as TranslationFilter,
            },
            {
              label: '승인 · 게시 완료',
              value: `${summary.completedCount}건`,
              sub:
                summary.rejectedCount > 0
                  ? `반려(수정 필요) ${summary.rejectedCount}건`
                  : '최종 완료된 문서',
              accent: '#047857',
              filter: 'COMPLETED' as TranslationFilter,
            },
            {
              label: '누적 완료 분량',
              value:
                summary.totalCompletedChars > 0
                  ? `약 ${summary.totalCompletedChars.toLocaleString()}자`
                  : '0자',
              sub: `메모 ${summary.totalMemosCount} · 채팅 ${summary.totalCommentsCount} · 문의 ${summary.totalInquiriesCount}`,
              accent: '#1F2937',
              filter: 'ALL' as TranslationFilter,
            },
          ].map((card) => (
            <div
              key={card.label}
              onClick={() => {
                setActiveTab('translations');
                setStatusFilter(card.filter);
              }}
              style={{
                backgroundColor: colors.surface,
                border: `1px solid ${colors.border}`,
                borderRadius: '10px',
                padding: '16px 18px',
                cursor: 'pointer',
                transition: 'border-color 0.15s ease',
              }}
            >
              <div
                style={{
                  fontSize: '12px',
                  fontWeight: 600,
                  color: colors.secondaryText,
                  marginBottom: '6px',
                }}
              >
                {card.label}
              </div>
              <div
                style={{
                  fontSize: '22px',
                  fontWeight: 700,
                  color: card.accent,
                  marginBottom: '4px',
                }}
              >
                {card.value}
              </div>
              <div style={{ fontSize: '11px', color: colors.secondaryText }}>
                {card.sub}
              </div>
            </div>
          ))}
        </div>

        {/* 내가 주로 번역한 분야 (카테고리 분포) */}
        {categoryStats.length > 0 && (
          <div
            style={{
              backgroundColor: colors.surface,
              border: `1px solid ${colors.border}`,
              borderRadius: '10px',
              padding: '16px 18px',
              marginBottom: '20px',
            }}
          >
            <div
              style={{
                fontSize: '13px',
                fontWeight: 600,
                color: '#111827',
                marginBottom: '12px',
              }}
            >
              내가 번역한 분야별 분포
            </div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                gap: '10px 20px',
              }}
            >
              {categoryStats.slice(0, 6).map((cat) => {
                const pct =
                  totalCategoryCount > 0
                    ? Math.round((cat.count / totalCategoryCount) * 100)
                    : 0;
                return (
                  <div key={cat.categoryName}>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: '12px',
                        marginBottom: '4px',
                      }}
                    >
                      <span style={{ fontWeight: 500, color: '#111827' }}>
                        {cat.categoryName}
                      </span>
                      <span style={{ color: colors.secondaryText }}>
                        {cat.count}건 (완료 {cat.completedCount}건)
                      </span>
                    </div>
                    <div
                      style={{
                        height: '6px',
                        borderRadius: '999px',
                        backgroundColor: '#E5E7EB',
                        overflow: 'hidden',
                      }}
                    >
                      <div
                        style={{
                          width: `${Math.max(pct, 6)}%`,
                          height: '100%',
                          backgroundColor: '#374151',
                          borderRadius: '999px',
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* 탭 바 */}
        <div
          role="tablist"
          style={{
            display: 'flex',
            gap: '8px',
            marginBottom: '16px',
            flexWrap: 'wrap',
          }}
        >
          {[
            {
              key: 'translations' as ActivityTab,
              label: '내 번역 이력',
              count: activity.translations.length,
              icon: <FileText size={14} />,
            },
            {
              key: 'timeline' as ActivityTab,
              label: '최근 활동 타임라인',
              count: timeline.length,
              icon: <Clock size={14} />,
            },
            {
              key: 'notes' as ActivityTab,
              label: '내가 남긴 메모 · 채팅',
              count: memos.length + comments.length,
              icon: <MessageSquare size={14} />,
            },
            {
              key: 'inquiries' as ActivityTab,
              label: '내 문의 내역',
              count: inquiries.length,
              icon: <HelpCircle size={14} />,
            },
          ].map((tab) => {
            const active = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(tab.key)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '8px 14px',
                  borderRadius: '8px',
                  fontSize: '13px',
                  fontWeight: active ? 600 : 500,
                  cursor: 'pointer',
                  border: active
                    ? '1px solid #1F2937'
                    : `1px solid ${colors.border}`,
                  backgroundColor: active ? '#1F2937' : colors.surface,
                  color: active ? '#FFFFFF' : colors.primaryText,
                }}
              >
                {tab.icon}
                <span>{tab.label}</span>
                <span
                  style={{
                    fontSize: '11px',
                    fontWeight: 600,
                    padding: '1px 6px',
                    borderRadius: '999px',
                    backgroundColor: active
                      ? 'rgba(255,255,255,0.2)'
                      : '#F3F4F6',
                    color: active ? '#FFFFFF' : colors.secondaryText,
                  }}
                >
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        {/* 탭 1: 내 번역 이력 */}
        {activeTab === 'translations' && (
          <div
            style={{
              backgroundColor: colors.surface,
              border: `1px solid ${colors.border}`,
              borderRadius: '10px',
              padding: '18px',
            }}
          >
            {/* 필터 바 */}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '12px',
                marginBottom: '16px',
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                {(
                  [
                    { key: 'ALL', label: '전체' },
                    { key: 'IN_TRANSLATION', label: '번역 중' },
                    { key: 'PENDING_REVIEW', label: '검토 대기' },
                    { key: 'COMPLETED', label: '승인 · 게시' },
                    { key: 'REJECTED', label: '반려됨' },
                  ] as const
                ).map((f) => {
                  const on = statusFilter === f.key;
                  return (
                    <button
                      key={f.key}
                      type="button"
                      onClick={() => setStatusFilter(f.key)}
                      style={{
                        padding: '5px 11px',
                        borderRadius: '999px',
                        fontSize: '12px',
                        fontWeight: on ? 600 : 500,
                        cursor: 'pointer',
                        border: on
                          ? '1px solid #374151'
                          : `1px solid ${colors.border}`,
                        backgroundColor: on ? '#374151' : colors.surface,
                        color: on ? '#FFFFFF' : colors.primaryText,
                      }}
                    >
                      {f.label}
                    </button>
                  );
                })}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '12px', color: colors.secondaryText }}>
                  기간
                </span>
                <select
                  value={selectedMonth}
                  onChange={(e) => setSelectedMonth(e.target.value)}
                  style={{
                    height: '30px',
                    padding: '0 8px',
                    borderRadius: '6px',
                    border: `1px solid ${colors.border}`,
                    backgroundColor: colors.surface,
                    fontSize: '12px',
                    color: colors.primaryText,
                  }}
                >
                  <option value="ALL">전체 기간</option>
                  {monthOptions.map((m) => (
                    <option key={m} value={m}>
                      {formatMonthLabel(m)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {filteredTranslations.length === 0 ? (
              <div
                style={{
                  padding: '40px 16px',
                  textAlign: 'center',
                  color: colors.secondaryText,
                  fontSize: '13px',
                }}
              >
                선택한 조건에 해당하는 번역 이력이 없습니다.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {filteredTranslations.map((item) => {
                  const bucket = classifyTranslation(item);
                  const isRejected = bucket === 'REJECTED';
                  const canResume =
                    item.status === 'IN_TRANSLATION' || isRejected;
                  return (
                    <div
                      key={item.documentId}
                      style={{
                        padding: '14px 16px',
                        borderRadius: '8px',
                        border: `1px solid ${isRejected ? '#FCA5A5' : colors.border}`,
                        backgroundColor: isRejected ? '#FEF2F2' : '#FAFAFA',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '8px',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: '12px',
                          flexWrap: 'wrap',
                        }}
                      >
                        <div style={{ flex: 1, minWidth: '220px' }}>
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: '8px',
                              marginBottom: '4px',
                              flexWrap: 'wrap',
                            }}
                          >
                            <StatusBadge
                              status={item.status as DocumentState}
                              compact
                            />
                            {isRejected && (
                              <span
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '3px',
                                  padding: '2px 6px',
                                  borderRadius: '4px',
                                  fontSize: '11px',
                                  fontWeight: 600,
                                  backgroundColor: '#FEE2E2',
                                  color: '#B91C1C',
                                }}
                              >
                                <AlertCircle size={12} />
                                반려됨
                              </span>
                            )}
                            <span
                              style={{
                                fontSize: '14px',
                                fontWeight: 600,
                                color: '#111827',
                              }}
                            >
                              {item.title}
                            </span>
                          </div>
                          <div
                            style={{
                              fontSize: '12px',
                              color: colors.secondaryText,
                              display: 'flex',
                              gap: '10px',
                              flexWrap: 'wrap',
                            }}
                          >
                            <span>{item.categoryName}</span>
                            {item.estimatedLength ? (
                              <span>
                                · 약 {item.estimatedLength.toLocaleString()}자
                              </span>
                            ) : null}
                            {item.updatedAt && (
                              <span>
                                · 최근 수정 {formatLastModifiedDate(item.updatedAt)}
                              </span>
                            )}
                          </div>
                        </div>

                        <div
                          style={{
                            display: 'flex',
                            gap: '6px',
                            alignItems: 'center',
                            flexShrink: 0,
                          }}
                        >
                          <Button
                            variant="secondary"
                            onClick={() =>
                              navigate(`/documents/${item.documentId}?from=activity`)
                            }
                            style={{ fontSize: '12px', padding: '6px 10px' }}
                          >
                            상세보기
                          </Button>
                          {canResume && (
                            <Button
                              variant="primary"
                              onClick={() =>
                                navigate(`/translations/${item.documentId}/work`, {
                                  state: { from: '/activity' },
                                })
                              }
                              style={{ fontSize: '12px', padding: '6px 12px' }}
                            >
                              {isRejected ? '다시 이어하기' : '이어하기'}
                            </Button>
                          )}
                          {item.publishedUrl && (
                            <a
                              href={item.publishedUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '4px',
                                padding: '6px 10px',
                                borderRadius: '8px',
                                fontSize: '12px',
                                fontWeight: 600,
                                backgroundColor: '#ECFDF5',
                                color: '#047857',
                                border: '1px solid #A7F3D0',
                                textDecoration: 'none',
                              }}
                            >
                              게시 글 보기
                              <ExternalLink size={12} />
                            </a>
                          )}
                        </div>
                      </div>

                      {/* 검토 코멘트 / 반려 사유 */}
                      {item.reviewComment && (
                        <div
                          style={{
                            padding: '8px 12px',
                            borderRadius: '6px',
                            backgroundColor: isRejected ? '#FFFFFF' : '#F3F4F6',
                            border: `1px solid ${isRejected ? '#FECACA' : colors.border}`,
                            fontSize: '12px',
                            color: '#374151',
                            lineHeight: 1.5,
                          }}
                        >
                          <strong style={{ color: isRejected ? '#B91C1C' : '#111827' }}>
                            {isRejected ? '반려 사유' : '검토 코멘트'}
                            {item.reviewerName ? ` (${item.reviewerName})` : ''}:
                          </strong>{' '}
                          {item.reviewComment}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* 탭 2: 최근 활동 타임라인 */}
        {activeTab === 'timeline' && (
          <div
            style={{
              backgroundColor: colors.surface,
              border: `1px solid ${colors.border}`,
              borderRadius: '10px',
              padding: '18px',
            }}
          >
            {timeline.length === 0 ? (
              <div
                style={{
                  padding: '40px 16px',
                  textAlign: 'center',
                  color: colors.secondaryText,
                  fontSize: '13px',
                }}
              >
                아직 기록된 활동이 없습니다.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {timeline.map((item, idx) => {
                  const meta = TIMELINE_META[item.type] || {
                    label: item.type,
                    bg: '#F3F4F6',
                    color: '#374151',
                  };
                  return (
                    <div
                      key={`${item.type}-${item.targetId}-${idx}`}
                      onClick={() => {
                        if (item.targetType === 'INQUIRY') {
                          navigate(`/inquiries/${item.targetId}`);
                        } else {
                          navigate(`/documents/${item.targetId}?from=activity`);
                        }
                      }}
                      style={{
                        padding: '12px 14px',
                        borderRadius: '8px',
                        border: `1px solid ${colors.border}`,
                        backgroundColor: '#FAFAFA',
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
                            display: 'flex',
                            alignItems: 'center',
                            gap: '8px',
                            marginBottom: '4px',
                            flexWrap: 'wrap',
                          }}
                        >
                          <span
                            style={{
                              padding: '2px 7px',
                              borderRadius: '4px',
                              fontSize: '11px',
                              fontWeight: 600,
                              backgroundColor: meta.bg,
                              color: meta.color,
                              flexShrink: 0,
                            }}
                          >
                            {meta.label}
                          </span>
                          <span
                            style={{
                              fontSize: '13px',
                              fontWeight: 600,
                              color: '#111827',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {item.title}
                          </span>
                        </div>
                        <div style={{ fontSize: '12px', color: colors.secondaryText }}>
                          {item.description}
                        </div>
                      </div>
                      {item.createdAt && (
                        <div
                          style={{
                            fontSize: '11px',
                            color: colors.secondaryText,
                            flexShrink: 0,
                          }}
                        >
                          {formatLastModifiedDate(item.createdAt)}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* 탭 3: 내가 남긴 메모 · 채팅 */}
        {activeTab === 'notes' && (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
              gap: '16px',
            }}
          >
            {/* 작업 메모 */}
            <div
              style={{
                backgroundColor: colors.surface,
                border: `1px solid ${colors.border}`,
                borderRadius: '10px',
                padding: '18px',
              }}
            >
              <h2
                style={{
                  fontSize: '14px',
                  fontWeight: 600,
                  color: '#111827',
                  marginBottom: '12px',
                }}
              >
                내가 남긴 작업 메모 ({memos.length})
              </h2>
              {memos.length === 0 ? (
                <div style={{ fontSize: '13px', color: colors.secondaryText, padding: '20px 0' }}>
                  남긴 작업 메모가 없습니다.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  {memos.map((m) => (
                    <div
                      key={m.id}
                      onClick={() => navigate(`/documents/${m.documentId}?from=activity`)}
                      style={{
                        padding: '12px',
                        borderRadius: '8px',
                        border: '1px solid #FDE68A',
                        backgroundColor: '#FFFBEB',
                        cursor: 'pointer',
                      }}
                    >
                      <div
                        style={{
                          fontSize: '13px',
                          fontWeight: 600,
                          color: '#111827',
                          marginBottom: '4px',
                        }}
                      >
                        {m.documentTitle}
                      </div>
                      <div
                        style={{
                          fontSize: '12px',
                          color: '#374151',
                          whiteSpace: 'pre-wrap',
                          lineHeight: 1.5,
                        }}
                      >
                        {m.memo}
                      </div>
                      {m.terms && (
                        <div
                          style={{
                            marginTop: '6px',
                            fontSize: '11px',
                            color: '#92400E',
                          }}
                        >
                          주의 용어: {m.terms}
                        </div>
                      )}
                      {m.createdAt && (
                        <div
                          style={{
                            marginTop: '6px',
                            fontSize: '11px',
                            color: colors.secondaryText,
                          }}
                        >
                          {formatLastModifiedDate(m.createdAt)}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 문서 채팅 */}
            <div
              style={{
                backgroundColor: colors.surface,
                border: `1px solid ${colors.border}`,
                borderRadius: '10px',
                padding: '18px',
              }}
            >
              <h2
                style={{
                  fontSize: '14px',
                  fontWeight: 600,
                  color: '#111827',
                  marginBottom: '12px',
                }}
              >
                내가 남긴 문서 채팅 ({comments.length})
              </h2>
              {comments.length === 0 ? (
                <div style={{ fontSize: '13px', color: colors.secondaryText, padding: '20px 0' }}>
                  남긴 문서 채팅이 없습니다.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  {comments.map((c) => (
                    <div
                      key={c.id}
                      onClick={() => navigate(`/documents/${c.documentId}?from=activity`)}
                      style={{
                        padding: '12px',
                        borderRadius: '8px',
                        border: `1px solid ${colors.border}`,
                        backgroundColor: '#FAFAFA',
                        cursor: 'pointer',
                      }}
                    >
                      <div
                        style={{
                          fontSize: '13px',
                          fontWeight: 600,
                          color: '#111827',
                          marginBottom: '4px',
                        }}
                      >
                        {c.documentTitle}
                      </div>
                      <div
                        style={{
                          fontSize: '12px',
                          color: '#374151',
                          whiteSpace: 'pre-wrap',
                          lineHeight: 1.5,
                        }}
                      >
                        {c.content}
                      </div>
                      {c.createdAt && (
                        <div
                          style={{
                            marginTop: '6px',
                            fontSize: '11px',
                            color: colors.secondaryText,
                          }}
                        >
                          {formatLastModifiedDate(c.createdAt)}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* 탭 4: 내 문의 내역 */}
        {activeTab === 'inquiries' && (
          <div
            style={{
              backgroundColor: colors.surface,
              border: `1px solid ${colors.border}`,
              borderRadius: '10px',
              padding: '18px',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: '14px',
              }}
            >
              <span style={{ fontSize: '13px', color: colors.secondaryText }}>
                내가 작성한 문의 글과 답변 상태를 확인할 수 있습니다.
              </span>
              <Button
                variant="primary"
                onClick={() => navigate('/inquiries/new')}
                style={{ fontSize: '12px', padding: '6px 12px' }}
              >
                새 문의 작성
              </Button>
            </div>
            {inquiries.length === 0 ? (
              <div
                style={{
                  padding: '36px 16px',
                  textAlign: 'center',
                  color: colors.secondaryText,
                  fontSize: '13px',
                }}
              >
                작성한 문의 글이 없습니다.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {inquiries.map((inq) => (
                  <div
                    key={inq.id}
                    onClick={() => navigate(`/inquiries/${inq.id}`)}
                    style={{
                      padding: '12px 14px',
                      borderRadius: '8px',
                      border: `1px solid ${colors.border}`,
                      backgroundColor: '#FAFAFA',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '12px',
                      cursor: 'pointer',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px',
                          padding: '2px 7px',
                          borderRadius: '4px',
                          fontSize: '11px',
                          fontWeight: 600,
                          backgroundColor: inq.answered ? '#ECFDF5' : '#F3F4F6',
                          color: inq.answered ? '#047857' : '#6B7280',
                          flexShrink: 0,
                        }}
                      >
                        {inq.answered && <CheckCircle2 size={12} />}
                        {inq.answered ? `답변 완료 (${inq.replyCount})` : '답변 대기'}
                      </span>
                      <span
                        style={{
                          fontSize: '13px',
                          fontWeight: 600,
                          color: '#111827',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {inq.title}
                      </span>
                    </div>
                    {inq.createdAt && (
                      <span
                        style={{
                          fontSize: '11px',
                          color: colors.secondaryText,
                          flexShrink: 0,
                        }}
                      >
                        {formatLastModifiedDate(inq.createdAt)}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export default MyActivity;
