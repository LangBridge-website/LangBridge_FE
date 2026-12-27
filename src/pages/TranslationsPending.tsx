import type React from "react";
import { useState, useMemo, useEffect, useCallback, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { Table, type TableColumn } from "../components/Table";
import { ChevronDown, ChevronRight, Star } from "lucide-react";
import {
	type DocumentListItem,
	Priority,
	DocumentFilter,
	type DocumentSortOption,
} from "../types/document";
import { DocumentState } from "../types/translation";
import { colors } from "../constants/designTokens";
import { Button } from "../components/Button";
import {
	documentApi,
	type DocumentResponse,
} from "../services/documentApi";
import { categoryApi } from "../services/categoryApi";
import {
	translationWorkApi,
	type LockStatusResponse,
} from "../services/translationWorkApi";
import { formatLastModifiedDate } from "../utils/dateUtils";
import {
	buildCategoryMapFromList,
	resolveCategoryDisplayName,
} from "../utils/categoryDisplay";
import { formatTranslationListVersionLabel } from "../utils/versionDisplay";
import {
	minorNamesForMajor,
	splitCategoryName,
	uniqueSortedMajorNames,
} from "../utils/categoryHierarchy";
import { StatusBadge } from "../components/StatusBadge";
import {
	DOCUMENT_STATUS_LABELS,
	DOCUMENT_STATUS_ORDER,
	DOCUMENT_STATUS_STYLES,
} from "../constants/documentStatusLabels";
import { useUser } from "../contexts/UserContext";
import { UserRole } from "../types/user";
import { useSourceCopyMetadata } from "../hooks/useSourceCopyMetadata";

/** 원문·복사본 공통: 빈 배열 = 전체, 그 외 = 선택한 DocumentState 중 하나와 같으면 일치 */
function documentMatchesStatusFilter(
	status: DocumentState | string | null | undefined,
	filters: DocumentState[],
): boolean {
	if (filters.length === 0) return true;
	const s = status == null ? "" : String(status);
	return filters.some((f) => s === f);
}

function compareByCreatedAtThenId(
	a: DocumentListItem,
	b: DocumentListItem,
): number {
	const ac = a.createdAt || "";
	const bc = b.createdAt || "";
	const t = ac.localeCompare(bc);
	if (t !== 0) return t;
	return a.id - b.id;
}

function compareDocumentsForSort(
	a: DocumentListItem,
	b: DocumentListItem,
	sort: DocumentSortOption,
): number {
	if (sort.field === "createdAt") {
		const t = compareByCreatedAtThenId(a, b);
		return sort.order === "asc" ? t : -t;
	}
	let primary = 0;
	if (sort.field === "lastModified") {
		const aTime = a.lastModified || "";
		const bTime = b.lastModified || "";
		primary =
			sort.order === "asc"
				? aTime.localeCompare(bTime)
				: bTime.localeCompare(aTime);
	} else if (sort.field === "title") {
		primary =
			sort.order === "asc"
				? a.title.localeCompare(b.title)
				: b.title.localeCompare(a.title);
	} else if (sort.field === "estimatedLength") {
		const av = a.estimatedLength ?? 0;
		const bv = b.estimatedLength ?? 0;
		primary = sort.order === "asc" ? av - bv : bv - av;
	}
	if (primary !== 0) return primary;
	return compareByCreatedAtThenId(a, b);
}

/**
 * 진행률 계산 함수
 * @param completedParagraphs 완료된 문단 인덱스 배열
 * @param totalParagraphs 전체 문단 수
 * @returns 진행률 (0-100)
 */
function calculateProgress(
	completedParagraphs: number[] | undefined,
	totalParagraphs: number,
): number {
	if (!completedParagraphs || completedParagraphs.length === 0) {
		return 0;
	}
	if (totalParagraphs === 0) {
		return 0;
	}
	return Math.round((completedParagraphs.length / totalParagraphs) * 100);
}

function getSourceLabel(originalUrl?: string): string | null {
	if (!originalUrl) return null;
	try {
		const host = new URL(originalUrl).hostname
			.toLowerCase()
			.replace(/^www\./, "");
		if (host === "crev.info") return "CREV";
		if (host === "icr.org") return "ICR";
		if (host === "creation.com") return "CREATION";
		if (host === "ancientpatriarchs.wordpress.com") return "ANCIENTPATRIARCHS";
		return "기타";
	} catch {
		return "기타";
	}
}

// DocumentResponse를 DocumentListItem으로 변환
const convertToDocumentListItem = (
	doc: DocumentResponse & {
		lockInfo?: LockStatusResponse | null;
	},
	categoryMap?: Map<number, string>,
	originalParagraphCount?: number,
): DocumentListItem => {
	// 진행률 계산
	let progress = 0;

	if (doc.status === "APPROVED" || doc.status === "PUBLISHED") {
		progress = 100;
	} else if (doc.status === "IN_TRANSLATION") {
		const totalParagraphs = originalParagraphCount ?? 0;
		if (totalParagraphs > 0) {
			progress = calculateProgress(doc.completedParagraphs, totalParagraphs);
		}
	}
	// PENDING_TRANSLATION 상태는 기본값 0% 유지

	// 마감일 계산 (임시로 createdAt 기준으로 계산, 나중에 deadline 필드 추가 필요)
	const createdAt = new Date(doc.createdAt);
	const now = new Date();
	const diffDays = Math.ceil(
		(createdAt.getTime() + 7 * 24 * 60 * 60 * 1000 - now.getTime()) /
		(1000 * 60 * 60 * 24),
	);
	const deadline = diffDays > 0 ? `${diffDays}일 후` : "마감됨";

	// 우선순위 (임시로 기본값, 나중에 priority 필드 추가 필요)
	const priority = Priority.MEDIUM;

	const category = resolveCategoryDisplayName(
		doc.categoryId,
		categoryMap ?? new Map(),
	);

	return {
		id: doc.id,
		title: doc.title,
		category,
		categoryId: doc.categoryId,
		estimatedLength: doc.estimatedLength,
		progress,
		deadline,
		priority,
		status: doc.status as DocumentState,
		lastModified: doc.updatedAt
			? formatLastModifiedDate(doc.updatedAt)
			: undefined,
		createdAt: doc.createdAt,
		assignedManager: doc.lastModifiedBy?.name,
		isFinal: !!(doc as DocumentResponse).currentVersionIsFinal,
		originalUrl: doc.originalUrl,
	};
};

export default function TranslationsPending() {
	const navigate = useNavigate();
	const { user } = useUser();
	const isAdmin =
		user?.role === UserRole.SUPER_ADMIN || user?.role === UserRole.ADMIN;
	const [documents, setDocuments] = useState<DocumentListItem[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	/** 카테고리: 대분류·소분류 (이름이 `대-소` 형태일 때만 소분류 표시) */
	const [selectedCategoryMajor, setSelectedCategoryMajor] =
		useState<string>("전체");
	const [selectedCategoryMinor, setSelectedCategoryMinor] =
		useState<string>("전체");
	const [selectedSourceLabel, setSelectedSourceLabel] =
		useState<string>("전체");
	/** 비어 있으면 전체(필터 없음). 여러 개 선택 시 OR 조건 */
	const [selectedStatuses, setSelectedStatuses] = useState<DocumentState[]>([]);
	const [sortOption, setSortOption] = useState<DocumentSortOption>({
		field: "createdAt",
		order: "desc",
	});
	const [categoryMap, setCategoryMap] = useState<Map<number, string>>(
		new Map(),
	);
	const [favoriteStatus, setFavoriteStatus] = useState<Map<number, boolean>>(
		new Map(),
	);
	const [expandedSourceIds, setExpandedSourceIds] = useState<Set<number>>(
		new Set(),
	);
	const [copiesBySourceId, setCopiesBySourceId] = useState<
		Map<number, DocumentListItem[]>
	>(new Map());
	/** 해당 원문의 복사본(수정 중인 사람들의 문서) 로딩 중인 원문 ID */
	const [loadingCopySourceIds, setLoadingCopySourceIds] = useState<Set<number>>(
		new Set(),
	);
	const [startTranslationLoading, setStartTranslationLoading] = useState(false);
	const [continueTranslationLoading, setContinueTranslationLoading] =
		useState(false);
	const [quickTab, setQuickTab] = useState<"untranslated" | "mine" | "others" | "all">(
		"untranslated",
	);
	const hasAutoSelectedTabRef = useRef(false);
	const [abandonedSourceIds, setAbandonedSourceIds] = useState<Set<number>>(
		new Set(),
	);
	const [duplicateModal, setDuplicateModal] = useState<{
		mode: "start" | "continue";
		targetDoc: DocumentListItem & {
			sourceDocumentId?: number;
			latestHandover?: DocumentResponse["latestHandover"];
		};
		existingCopyId: number;
		existingCopyTitle: string;
	} | null>(null);
	const [replaceSubmitting, setReplaceSubmitting] = useState(false);
	const [handoverPreviewRow, setHandoverPreviewRow] = useState<
		(DocumentListItem & {
			sourceDocumentId?: number;
			createdById?: number;
			latestHandover?: DocumentResponse["latestHandover"];
		}) | null
	>(null);
	const [abandonTargetRow, setAbandonTargetRow] = useState<
		(DocumentListItem & { sourceDocumentId?: number }) | null
	>(null);
	const [abandonLoading, setAbandonLoading] = useState(false);
	const [actionConfirmModal, setActionConfirmModal] = useState<{
		type: "takeover" | "directEdit";
		row: DocumentListItem & {
			sourceDocumentId?: number;
			latestHandover?: DocumentResponse["latestHandover"];
		};
	} | null>(null);

	const copiesBySourceIdRef = useRef(copiesBySourceId);
	copiesBySourceIdRef.current = copiesBySourceId;
	const completedParagraphsByDocIdRef = useRef<Map<number, number[]>>(
		new Map(),
	);

	// 찜 상태 로드 (일괄 API 1회 — 문서마다 isFavorite 호출하지 않음)
	useEffect(() => {
		const loadFavoriteStatus = async () => {
			if (documents.length === 0) {
				setFavoriteStatus(new Map());
				return;
			}
			try {
				const ids = documents.map((d) => d.id);
				const favoriteIds = await documentApi.getFavoriteBulkStatus(ids);
				const favoriteSet = new Set(favoriteIds);
				const favoriteMap = new Map<number, boolean>();
				for (const doc of documents) {
					favoriteMap.set(doc.id, favoriteSet.has(doc.id));
				}
				setFavoriteStatus(favoriteMap);
			} catch (error) {
				console.warn(
					"찜 일괄 조회 실패, 개별 조회로 대체:",
					error,
				);
				try {
					const favoriteMap = new Map<number, boolean>();
					await Promise.all(
						documents.map(async (doc) => {
							try {
								const isFavorite = await documentApi.isFavorite(doc.id);
								favoriteMap.set(doc.id, isFavorite);
							} catch {
								favoriteMap.set(doc.id, false);
							}
						}),
					);
					setFavoriteStatus(favoriteMap);
				} catch (e2) {
					console.error("찜 상태 로드 실패:", e2);
					const fallback = new Map<number, boolean>();
					for (const doc of documents) {
						fallback.set(doc.id, false);
					}
					setFavoriteStatus(fallback);
				}
			}
		};
		loadFavoriteStatus();
	}, [documents]);

	// 문서·카테고리 동시 로드 (원문 행에 카테고리 ID만 보이는 레이스 방지)
	useEffect(() => {
		let cancelled = false;

		const fetchDocuments = async () => {
			try {
				setLoading(true);
				setError(null);

				const [categoryList, response] = await Promise.all([
					categoryApi.getAllCategories(),
					documentApi.getAllDocuments({
						sourcesOnly: true,
					}),
				]);

				const map = buildCategoryMapFromList(categoryList);
				if (!cancelled) {
					setCategoryMap(map);
				}

				const pendingDocs = response.filter((doc) =>
					[
						"PENDING_TRANSLATION",
						"IN_TRANSLATION",
						"PENDING_REVIEW",
						"APPROVED",
						"PUBLISHED",
					].includes(doc.status),
				);

				const completedMap = new Map<number, number[]>();
				for (const doc of pendingDocs) {
					if (doc.completedParagraphs?.length) {
						completedMap.set(doc.id, doc.completedParagraphs);
					}
				}
				completedParagraphsByDocIdRef.current = completedMap;

				if (cancelled) return;

				const converted = pendingDocs.map((doc) => {
					const item = convertToDocumentListItem(doc, map);
					if (
						["PENDING_REVIEW", "APPROVED", "PUBLISHED"].includes(doc.status) &&
						doc.lastModifiedBy?.name
					) {
						item.currentWorker = doc.lastModifiedBy.name;
					} else if (doc.status === "IN_TRANSLATION" && doc.createdBy?.name) {
						item.currentWorker = doc.createdBy.name;
					}
					if (doc.currentVersionId)
						item.currentVersionId = doc.currentVersionId;
					if (doc.currentVersionNumber != null)
						item.currentVersionNumber = doc.currentVersionNumber;
					if (doc.userFacingVersionNumber != null)
						item.userFacingVersionNumber = doc.userFacingVersionNumber;
					if (doc.currentVersionIsFinal != null)
						item.isFinal = doc.currentVersionIsFinal;
					if (doc.adminTranslationSessionActive != null)
						item.adminTranslationSessionActive =
							doc.adminTranslationSessionActive;
					if (doc.adminSessionCopyDocumentId != null)
						item.adminSessionCopyDocumentId = doc.adminSessionCopyDocumentId;
					if (doc.adminSessionUser)
						item.adminSessionUser = doc.adminSessionUser;
					return item;
				});
				setDocuments(converted);
			} catch (error) {
				if (cancelled) return;
				console.error("❌ 문서 목록 조회 실패:", error);
				if (error instanceof Error) {
					setError(`문서 목록을 불러오는데 실패했습니다: ${error.message}`);
				} else {
					setError("문서 목록을 불러오는데 실패했습니다.");
				}
				setDocuments([]);
			} finally {
				if (!cancelled) setLoading(false);
			}
		};

		fetchDocuments();
		return () => {
			cancelled = true;
		};
	}, []);

	// 카테고리 이름만 갱신 (원문·이미 로드된 복사본 행 포함)
	useEffect(() => {
		if (categoryMap.size === 0) return;
		const patchCategory = (doc: DocumentListItem): DocumentListItem => ({
			...doc,
			category: resolveCategoryDisplayName(doc.categoryId, categoryMap),
		});
		setDocuments((prev) => prev.map(patchCategory));
		setCopiesBySourceId((prev) => {
			const next = new Map(prev);
			for (const [sourceId, copies] of next) {
				next.set(sourceId, copies.map(patchCategory));
			}
			return next;
		});
	}, [categoryMap]);

	type RowItem = DocumentListItem & {
		isCopyRow?: boolean;
		sourceDocumentId?: number;
		isLoadingRow?: boolean;
		createdById?: number;
		rowNumber?: number;
		hasHandoverRequest?: boolean;
		latestHandover?: DocumentResponse["latestHandover"];
	};

	const toggleStatusFilter = useCallback((st: DocumentState) => {
		setSelectedStatuses((prev) =>
			prev.includes(st) ? prev.filter((x) => x !== st) : [...prev, st],
		);
	}, []);

	const mapCopiesResponseToListItems = useCallback(
		(docs: DocumentResponse[]): DocumentListItem[] => {
			return docs.map((doc) => {
				const listItem = convertToDocumentListItem(
					{
						...doc,
						originalVersion: undefined,
						lockInfo: null as LockStatusResponse | null,
					},
					categoryMap,
				);
				if (doc.createdBy?.name) listItem.currentWorker = doc.createdBy.name;
				if (doc.createdBy?.id != null)
					(listItem as RowItem).createdById = doc.createdBy.id;
				(listItem as RowItem).hasHandoverRequest = !!doc.latestHandover;
				(listItem as RowItem).latestHandover = doc.latestHandover;
				if (doc.currentVersionId)
					listItem.currentVersionId = doc.currentVersionId;
				if (doc.currentVersionNumber != null)
					listItem.currentVersionNumber = doc.currentVersionNumber;
				if (doc.userFacingVersionNumber != null)
					listItem.userFacingVersionNumber = doc.userFacingVersionNumber;
				if (doc.currentVersionIsFinal != null)
					listItem.isFinal = doc.currentVersionIsFinal;
				if (doc.adminTranslationSessionActive != null)
					listItem.adminTranslationSessionActive =
						doc.adminTranslationSessionActive;
				if (doc.adminSessionCopyDocumentId != null)
					listItem.adminSessionCopyDocumentId = doc.adminSessionCopyDocumentId;
				if (doc.adminSessionUser)
					listItem.adminSessionUser = doc.adminSessionUser;
				return listItem;
			});
		},
		[categoryMap],
	);

	const categoryMajorOptions = useMemo(
		() => uniqueSortedMajorNames(categoryMap.values()),
		[categoryMap],
	);

	const categoryMinorOptions = useMemo(
		() =>
			selectedCategoryMajor === "전체"
				? []
				: minorNamesForMajor(categoryMap.values(), selectedCategoryMajor),
		[categoryMap, selectedCategoryMajor],
	);

	const sourceLabelOptions = useMemo(() => {
		const set = new Set<string>();
		for (const doc of documents) {
			const label = getSourceLabel(doc.originalUrl);
			if (label) set.add(label);
		}
		const ordered = ["CREV", "ICR", "CREATION", "ANCIENTPATRIARCHS", "기타"];
		return ordered.filter((v) => set.has(v));
	}, [documents]);

	const documentMatchesCategoryFilter = useCallback(
		(doc: DocumentListItem) => {
			let categoryMatch = true;
			if (selectedCategoryMajor !== "전체") {
				const p = splitCategoryName(doc.category);
				if (!p) categoryMatch = false;
				else if (p.major !== selectedCategoryMajor) categoryMatch = false;
				else if (selectedCategoryMinor !== "전체") categoryMatch = p.minor === selectedCategoryMinor;
			}
			if (!categoryMatch) return false;
			if (selectedSourceLabel === "전체") return true;
			const label = getSourceLabel(doc.originalUrl) ?? "기타";
			return label === selectedSourceLabel;
		},
		[selectedCategoryMajor, selectedCategoryMinor, selectedSourceLabel],
	);

	/** 현재 카테고리에 해당하는 원문 id (복사본 프리패치·순번 N용) */
	const documentIdsInCategory = useMemo(() => {
		const filtered = [...documents].filter(documentMatchesCategoryFilter);
		return filtered.map((d) => d.id);
	}, [documents, documentMatchesCategoryFilter]);

	const progressDocumentIds = useMemo(
		() =>
			documents
				.filter((d) => d.status === DocumentState.IN_TRANSLATION)
				.map((d) => d.id),
		[documents],
	);

	const allSourceIds = useMemo(
		() => documents.map((d) => d.id).filter((id) => !Number.isNaN(id)),
		[documents],
	);

	const {
		generatedCopyCountBySourceId,
		myInTranslationBySourceId,
		originalParagraphCountByDocumentId,
	} = useSourceCopyMetadata(allSourceIds, user?.id, progressDocumentIds);

	const isMySourceInTranslation = useCallback(
		(sourceId: number) =>
			myInTranslationBySourceId.get(sourceId) === true &&
			!abandonedSourceIds.has(sourceId),
		[myInTranslationBySourceId, abandonedSourceIds],
	);

	const quickTabCounts = useMemo(() => {
		let untranslated = 0;
		let mine = 0;
		let others = 0;
		for (const doc of documents) {
			const copiesCount = generatedCopyCountBySourceId.get(doc.id);
			const isMine = isMySourceInTranslation(doc.id);
			if (copiesCount === 0) untranslated += 1;
			if (isMine) mine += 1;
			else if (copiesCount != null && copiesCount > 0) others += 1;
		}
		return {
			all: documents.length,
			untranslated,
			mine,
			others,
		};
	}, [documents, generatedCopyCountBySourceId, isMySourceInTranslation]);

	// 초기 로드 완료 시 미번역 문서가 0건이면 자동으로 '전체 보기' 탭으로 전환
	useEffect(() => {
		if (hasAutoSelectedTabRef.current) return;
		if (loading || documents.length === 0) return;
		if (generatedCopyCountBySourceId.size < documents.length) return;
		hasAutoSelectedTabRef.current = true;
		if (quickTabCounts.untranslated === 0) {
			setQuickTab("all");
		}
	}, [
		loading,
		documents.length,
		generatedCopyCountBySourceId.size,
		quickTabCounts.untranslated,
	]);

	/** 배치 문단 수 로드 후 IN_TRANSLATION 진행률 반영 */
	useEffect(() => {
		if (originalParagraphCountByDocumentId.size === 0) return;
		setDocuments((prev) =>
			prev.map((doc) => {
				if (doc.status !== DocumentState.IN_TRANSLATION) return doc;
				const total = originalParagraphCountByDocumentId.get(doc.id);
				if (total == null || total <= 0) return doc;
				const completed = completedParagraphsByDocIdRef.current.get(doc.id);
				return {
					...doc,
					progress: calculateProgress(completed, total),
				};
			}),
		);
	}, [originalParagraphCountByDocumentId]);

	/** 생성일 오름차순(동일 시 id) 기준 고정 순번 — 정렬과 무관하게 같은 문서는 항상 같은 N */
	const createdAtRankBySourceId = useMemo(() => {
		const filtered = [...documents].filter(documentMatchesCategoryFilter);
		filtered.sort(compareByCreatedAtThenId);
		const map = new Map<number, number>();
		filtered.forEach((d, i) => map.set(d.id, i + 1));
		return map;
	}, [documents, documentMatchesCategoryFilter]);

	/** 카테고리 + 정렬만 (상태는 원문·복사본 일치 여부로 별도 처리) */
	const categoryFilteredAndSortedDocuments = useMemo(() => {
		const filtered = [...documents].filter(documentMatchesCategoryFilter);
		if (sortOption.field === "generatedCopyCount") {
			filtered.sort((a, b) => {
				const av = generatedCopyCountBySourceId.get(a.id) ?? 0;
				const bv = generatedCopyCountBySourceId.get(b.id) ?? 0;
				const primary = sortOption.order === "asc" ? av - bv : bv - av;
				if (primary !== 0) return primary;
				return compareByCreatedAtThenId(a, b);
			});
		} else {
			filtered.sort((a, b) => compareDocumentsForSort(a, b, sortOption));
		}
		return filtered;
	}, [
		documents,
		documentMatchesCategoryFilter,
		sortOption,
		generatedCopyCountBySourceId,
	]);

	/** 상태 필터 ≠ 전체: 복사본 기준 모드(원문 전부 펼침, 복사본 행만 필터) */
	const isCopyFilterMode = selectedStatuses.length > 0;

	const copyFilterSourceIdsKey = useMemo(() => {
		if (!isCopyFilterMode) return "";
		return categoryFilteredAndSortedDocuments
			.map((d) => d.id)
			.sort((a, b) => a - b)
			.join(",");
	}, [isCopyFilterMode, categoryFilteredAndSortedDocuments]);

	/** 상태 필터 사용 시 복사본 전체 목록이 필요해 id별로 로드 */
	useEffect(() => {
		if (!isCopyFilterMode || !copyFilterSourceIdsKey) return;
		const ids = copyFilterSourceIdsKey
			.split(",")
			.map((s) => Number.parseInt(s, 10))
			.filter((n) => !Number.isNaN(n));
		let cancelled = false;
		for (const sourceId of ids) {
			if (copiesBySourceIdRef.current.has(sourceId)) continue;
			(async () => {
				try {
					const raw = await documentApi.getCopiesBySourceId(sourceId);
					if (cancelled) return;
					const items = mapCopiesResponseToListItems(raw);
					setCopiesBySourceId((prev) => {
						if (prev.has(sourceId)) return prev;
						const next = new Map(prev);
						next.set(sourceId, items);
						return next;
					});
				} catch {
					if (cancelled) return;
					setCopiesBySourceId((prev) => {
						if (prev.has(sourceId)) return prev;
						const next = new Map(prev);
						next.set(sourceId, []);
						return next;
					});
				}
			})();
		}
		return () => {
			cancelled = true;
		};
	}, [isCopyFilterMode, copyFilterSourceIdsKey, mapCopiesResponseToListItems]);

	/** 복사본 기준: 복사본이 있으면 그중 하나라도 맞을 때만 원문 행 표시. 복사본 없으면 원문 status만 사용. */
	const sourcesVisibleForTable = useMemo(() => {
		let list = categoryFilteredAndSortedDocuments;
		if (quickTab === "untranslated") {
			list = list.filter(
				(doc) => (generatedCopyCountBySourceId.get(doc.id) ?? -1) === 0,
			);
		} else if (quickTab === "mine") {
			list = list.filter((doc) => isMySourceInTranslation(doc.id));
		} else if (quickTab === "others") {
			list = list.filter((doc) => {
				const copiesCount = generatedCopyCountBySourceId.get(doc.id);
				return (
					copiesCount != null &&
					copiesCount > 0 &&
					!isMySourceInTranslation(doc.id)
				);
			});
		}
		if (!isCopyFilterMode) return list;
		return list.filter((doc) => {
			const copies = copiesBySourceId.get(doc.id);
			if (copies == null) return false;
			if (copies.length === 0)
				return documentMatchesStatusFilter(doc.status, selectedStatuses);
			return copies.some((c) =>
				documentMatchesStatusFilter(c.status, selectedStatuses),
			);
		});
	}, [
		categoryFilteredAndSortedDocuments,
		quickTab,
		generatedCopyCountBySourceId,
		isMySourceInTranslation,
		selectedStatuses,
		copiesBySourceId,
		isCopyFilterMode,
	]);

	const copyFilterPrefetchDone = useMemo(() => {
		if (!isCopyFilterMode) return true;
		if (categoryFilteredAndSortedDocuments.length === 0) return true;
		return categoryFilteredAndSortedDocuments.every((d) =>
			copiesBySourceId.has(d.id),
		);
	}, [isCopyFilterMode, categoryFilteredAndSortedDocuments, copiesBySourceId]);

	const tableData: RowItem[] = useMemo(() => {
		const rows: RowItem[] = [];
		for (const item of sourcesVisibleForTable) {
			rows.push({ ...item, isCopyRow: false });
			const rowExpanded = isCopyFilterMode
				? true
				: expandedSourceIds.has(item.id);
			if (rowExpanded) {
				const copies = copiesBySourceId.get(item.id); // 로딩 중이면 아직 키가 없어 undefined
				const isLoading = loadingCopySourceIds.has(item.id);
				if (isLoading && copies === undefined) {
					rows.push({
						id: -item.id,
						title: "이 문서를 수정 중인 문서 불러오는 중…",
						isCopyRow: true,
						sourceDocumentId: item.id,
						isLoadingRow: true,
						rowNumber: 1,
					} as RowItem);
				} else if (Array.isArray(copies)) {
					if (copies.length === 0) {
						rows.push({
							id: -item.id,
							title: "이 원문을 수정 중인 문서가 없습니다.",
							isCopyRow: true,
							sourceDocumentId: item.id,
							isLoadingRow: true,
							rowNumber: 1,
						} as RowItem);
					} else {
						const copiesFiltered =
							selectedStatuses.length === 0
								? copies
								: copies.filter((c) =>
									documentMatchesStatusFilter(c.status, selectedStatuses),
								);
						if (copiesFiltered.length === 0) {
							rows.push({
								id: -item.id - 1000000,
								title: "선택한 상태에 해당하는 복사본이 없습니다.",
								isCopyRow: true,
								sourceDocumentId: item.id,
								isLoadingRow: true,
								rowNumber: 1,
							} as RowItem);
						} else {
							const sortedCopies = [...copiesFiltered].sort((a, b) => {
								if (sortOption.field === "generatedCopyCount") {
									return compareByCreatedAtThenId(a, b);
								}
								return compareDocumentsForSort(a, b, sortOption);
							});
							sortedCopies.forEach((copy, idx) => {
								rows.push({
									...copy,
									isCopyRow: true,
									sourceDocumentId: item.id,
									rowNumber: idx + 1,
								});
							});
						}
					}
				}
			}
		}
		return rows;
	}, [
		sourcesVisibleForTable,
		expandedSourceIds,
		copiesBySourceId,
		loadingCopySourceIds,
		selectedStatuses,
		isCopyFilterMode,
		sortOption,
	]);

	const toggleSourceExpand = useCallback(
		async (sourceId: number) => {
			if (selectedStatuses.length > 0) return;
			const isCurrentlyExpanded = expandedSourceIds.has(sourceId);
			if (isCurrentlyExpanded) {
				setExpandedSourceIds((prev) => {
					const next = new Set(prev);
					next.delete(sourceId);
					return next;
				});
				return;
			}
			// 펼치자마자 확장하고, 복사본(이 문서를 수정하고 있는 사람들의 문서) 로드
			setExpandedSourceIds((prev) => new Set(prev).add(sourceId));
			if (!copiesBySourceId.has(sourceId)) {
				setLoadingCopySourceIds((prev) => new Set(prev).add(sourceId));
				try {
					const copies = await documentApi.getCopiesBySourceId(sourceId);
					const withMeta = mapCopiesResponseToListItems(copies);
					setCopiesBySourceId((prev) => {
						const m = new Map(prev);
						m.set(sourceId, withMeta);
						return m;
					});
				} catch (e) {
					console.warn("이 문서를 수정 중인 문서 목록 조회 실패:", sourceId, e);
					setCopiesBySourceId((prev) => {
						const m = new Map(prev);
						m.set(sourceId, []);
						return m;
					});
				} finally {
					setLoadingCopySourceIds((prev) => {
						const next = new Set(prev);
						next.delete(sourceId);
						return next;
					});
				}
			}
		},
		[
			expandedSourceIds,
			copiesBySourceId,
			mapCopiesResponseToListItems,
			selectedStatuses,
		],
	);

	const handleResumeMyTranslationFromSource = async (doc: DocumentListItem) => {
		if (startTranslationLoading) return;
		const cachedCopies = copiesBySourceId.get(doc.id) as RowItem[] | undefined;
		const cachedMine = cachedCopies?.find(
			(c) =>
				Number(c.createdById) === Number(user?.id) &&
				c.status === DocumentState.IN_TRANSLATION,
		);
		if (cachedMine) {
			navigate(`/translations/${cachedMine.id}/work`, {
				state: { from: "/translations/pending" },
			});
			return;
		}
		setStartTranslationLoading(true);
		try {
			const myCopy = await documentApi.getMyCopyBySourceId(doc.id);
			if (myCopy) {
				navigate(`/translations/${myCopy.id}/work`, {
					state: { from: "/translations/pending" },
				});
				return;
			}
			alert("편집 중인 내 글을 찾을 수 없습니다. 화면을 새로고침한 뒤 다시 시도해 주세요.");
		} catch (err) {
			console.error("내 편집본 조회 실패:", err);
			alert("편집 중인 내 글을 불러오지 못했습니다.");
		} finally {
			setStartTranslationLoading(false);
		}
	};

	const handleStartTranslation = async (doc: DocumentListItem) => {
		if (startTranslationLoading) return;

		if (doc.status === "APPROVED" || doc.status === "PUBLISHED") {
			const proceed = window.confirm(
				"이미 편집이 완료된 글입니다. 그래도 처음부터 새로 편집을 시작할까요?",
			);
			if (!proceed) return;
		}

		// 이미 내가 이 문서의 진행 중 복사본을 가지고 있는지 확인 (1인 1원문 1작업본)
		try {
			const myCopy = await documentApi.getMyCopyBySourceId(doc.id);
			if (myCopy && myCopy.status === "IN_TRANSLATION") {
				setDuplicateModal({
					mode: "start",
					targetDoc: doc,
					existingCopyId: myCopy.id,
					existingCopyTitle: myCopy.title,
				});
				return;
			}
		} catch (err) {
			console.warn("내 복사본 조회 실패:", err);
		}

		setStartTranslationLoading(true);
		try {
			const res = await translationWorkApi.startTranslation(doc.id);
			navigate(`/translations/${res.id}/work`, {
				state: { from: "/translations/pending" },
			});
		} catch (err: any) {
			if (err?.response?.status === 409) {
				try {
					const myCopy = await documentApi.getMyCopyBySourceId(doc.id);
					if (myCopy) {
						setDuplicateModal({
							mode: "start",
							targetDoc: doc,
							existingCopyId: myCopy.id,
							existingCopyTitle: myCopy.title,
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
				"편집을 시작하지 못했습니다. 잠시 후 다시 시도해 주세요.";
			alert(msg);
		} finally {
			setStartTranslationLoading(false);
		}
	};

	const handleContinueTranslation = async (doc: RowItem) => {
		if (continueTranslationLoading) return;
		const sourceId = doc.sourceDocumentId ?? doc.id;

		// 이미 내가 이 원문에서 진행 중인 복사본을 가지고 있는지 확인
		try {
			const myCopy = await documentApi.getMyCopyBySourceId(sourceId);
			if (myCopy && myCopy.status === "IN_TRANSLATION") {
				setDuplicateModal({
					mode: "continue",
					targetDoc: doc,
					existingCopyId: myCopy.id,
					existingCopyTitle: myCopy.title,
				});
				return;
			}
		} catch (err) {
			console.warn("내 복사본 조회 실패:", err);
		}

		setContinueTranslationLoading(true);
		try {
			const newDoc = await documentApi.copyForContinuation(doc.id);
			navigate(`/translations/${newDoc.id}/work`, {
				state: {
					from: "/translations/pending",
					inheritedHandover: doc.latestHandover,
				},
			});
		} catch (err: any) {
			if (err?.response?.status === 409) {
				try {
					const myCopy = await documentApi.getMyCopyBySourceId(sourceId);
					if (myCopy) {
						setDuplicateModal({
							mode: "continue",
							targetDoc: doc,
							existingCopyId: myCopy.id,
							existingCopyTitle: myCopy.title,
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
				"이어받기에 실패했습니다.";
			alert(msg);
		} finally {
			setContinueTranslationLoading(false);
		}
	};

	const handleConfirmReplaceAndProceed = async () => {
		if (!duplicateModal || replaceSubmitting) return;
		setReplaceSubmitting(true);
		try {
			if (duplicateModal.mode === "start") {
				const res = await translationWorkApi.startTranslation(
					duplicateModal.targetDoc.id,
					{ replaceExisting: true },
				);
				setDuplicateModal(null);
				navigate(`/translations/${res.id}/work`, {
					state: { from: "/translations/pending" },
				});
			} else {
				const newDoc = await documentApi.copyForContinuation(
					duplicateModal.targetDoc.id,
					{ replaceExisting: true },
				);
				const inheritedHandover = duplicateModal.targetDoc.latestHandover;
				setDuplicateModal(null);
				navigate(`/translations/${newDoc.id}/work`, {
					state: {
						from: "/translations/pending",
						inheritedHandover,
					},
				});
			}
		} catch (err: any) {
			const msg =
				err?.response?.data?.message ||
				err?.message ||
				"기존 작업 교체에 실패했습니다.";
			alert(msg);
		} finally {
			setReplaceSubmitting(false);
		}
	};

	const handleConfirmAbandonCopy = async () => {
		if (!abandonTargetRow || abandonLoading) return;
		setAbandonLoading(true);
		try {
			await documentApi.deleteDocument(abandonTargetRow.id);
			const sourceId = abandonTargetRow.sourceDocumentId;
			if (sourceId != null) {
				setCopiesBySourceId((prev) => {
					const next = new Map(prev);
					const list = next.get(sourceId);
					if (list) {
						next.set(
							sourceId,
							list.filter((c) => c.id !== abandonTargetRow.id),
						);
					}
					return next;
				});
				setAbandonedSourceIds((prev) => new Set(prev).add(sourceId));
			}
			setAbandonTargetRow(null);
		} catch (err: any) {
			const msg =
				err?.response?.data?.message ||
				err?.message ||
				"작업 중단에 실패했습니다. 잠시 후 다시 시도해 주세요.";
			alert(msg);
		} finally {
			setAbandonLoading(false);
		}
	};

	const handleViewDetail = (doc: DocumentListItem) => {
		navigate(`/documents/${doc.id}?from=pending`);
	};

	const handleToggleFavorite = async (
		doc: DocumentListItem,
		e: React.MouseEvent,
	) => {
		e.stopPropagation();
		try {
			const isFavorite = favoriteStatus.get(doc.id) || false;
			if (isFavorite) {
				await documentApi.removeFavorite(doc.id);
				setFavoriteStatus((prev) => {
					const newMap = new Map(prev);
					newMap.set(doc.id, false);
					return newMap;
				});
			} else {
				await documentApi.addFavorite(doc.id);
				setFavoriteStatus((prev) => {
					const newMap = new Map(prev);
					newMap.set(doc.id, true);
					return newMap;
				});
			}
		} catch (error) {
			console.error("찜 상태 변경 실패:", error);
			alert("찜 상태를 변경하는데 실패했습니다.");
		}
	};

	const getStatusText = (status: DocumentState) =>
		DOCUMENT_STATUS_LABELS[status] ?? String(status);

	const expandColumn: TableColumn<RowItem> = {
		key: "expand",
		label: "",
		width: "minmax(28px, 36px)",
		render: (item) => {
			if (item.isCopyRow || (item as RowItem).isLoadingRow) {
				return (
					<span style={{ display: "inline-block", width: 20, marginLeft: 8 }} />
				);
			}
			const expanded =
				selectedStatuses.length > 0 ? true : expandedSourceIds.has(item.id);
			const loading = loadingCopySourceIds.has(item.id);
			const copies = copiesBySourceId.get(item.id);
			const count =
				selectedStatuses.length > 0 && copies
					? copies.filter((c) =>
						documentMatchesStatusFilter(c.status, selectedStatuses),
					).length
					: (copies?.length ?? 0);
			return (
				<span
					style={{
						display: "flex",
						alignItems: "center",
						color: colors.primaryText,
					}}
				>
					{expanded ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
					{expanded && loading && (
						<span
							style={{
								fontSize: "11px",
								marginLeft: 4,
								color: colors.secondaryText,
							}}
						>
							…
						</span>
					)}
					{expanded && !loading && count > 0 && (
						<span
							style={{
								fontSize: "11px",
								marginLeft: 4,
								color: colors.secondaryText,
							}}
						>
							({count})
						</span>
					)}
				</span>
			);
		},
	};

	/** 번역 작업 화면에서 이어하기 세션이 붙은 복사본 행에만 뱃지 (다른 복사본/원문 행에는 미표시) */
	const renderAdminSessionBadge = (row: RowItem) => {
		if (row.isLoadingRow || !row.adminTranslationSessionActive) return null;
		const sessionCopyId = row.adminSessionCopyDocumentId;
		if (sessionCopyId == null) return null;
		if (!row.isCopyRow || Number(row.id) !== Number(sessionCopyId)) return null;
		const name = row.adminSessionUser?.name;
		return (
			<span
				title={name ? `현재 ${name} 관리자가 이 글을 직접 수정하고 있습니다.` : "현재 관리자가 이 글을 직접 수정하고 있습니다."}
				style={{
					display: "inline-block",
					padding: "2px 5px",
					borderRadius: "4px",
					fontSize: "10px",
					fontWeight: 500,
					backgroundColor: "#FFF3E0",
					color: "#E65100",
				}}
			>
				{name ? `관리자 편집 중 · ${name}` : "관리자 편집 중"}
			</span>
		);
	};

	const nColumn: TableColumn<RowItem> = {
		key: "createdAtOrder",
		label: "N",
		sortKey: "createdAt",
		width: "minmax(2.25rem, max-content)",
		align: "center",
		render: (item) => {
			const row = item as RowItem;
			if (row.isLoadingRow) {
				return (
					<span style={{ fontSize: "12px", color: colors.secondaryText }}>
						…
					</span>
				);
			}
			if (row.isCopyRow) {
				return (
					<span style={{ fontSize: "12px", color: colors.secondaryText }} />
				);
			}
			const n = createdAtRankBySourceId.get(item.id);
			return (
				<span
					style={{
						fontSize: "12px",
						color: colors.primaryText,
						fontWeight: 600,
					}}
					title="문서 생성일 기준 순번"
				>
					{n != null ? n : "—"}
				</span>
			);
		},
	};

	const numberColumn: TableColumn<RowItem> = {
		key: "rowNumber",
		label: "편집 수",
		sortKey: "generatedCopyCount",
		width: "minmax(2.5rem, max-content)",
		align: "center",
		render: (item) => {
			const row = item as RowItem;
			if (row.isLoadingRow) {
				return (
					<span style={{ fontSize: "12px", color: colors.secondaryText }}>
						…
					</span>
				);
			}
			if (row.isCopyRow) {
				return (
					<span style={{ fontSize: "12px", color: colors.secondaryText }} />
				);
			}
			const generated = generatedCopyCountBySourceId.get(item.id);
			if (generated === undefined) {
				return (
					<span style={{ fontSize: "12px", color: colors.secondaryText }}>
						…
					</span>
				);
			}
			return (
				<span
					style={{
						fontSize: "12px",
						color: colors.primaryText,
						fontWeight: 600,
					}}
					title="이 글에서 편집이 진행된 문서 수"
				>
					{generated}
				</span>
			);
		},
	};

	const handleColumnSort = useCallback((sortKey: string) => {
		setSortOption((prev) => {
			if (prev.field === sortKey) {
				return {
					field: prev.field,
					order: prev.order === "asc" ? "desc" : "asc",
				};
			}
			if (sortKey === "createdAt") {
				return { field: "createdAt", order: "asc" };
			}
			return { field: sortKey as DocumentSortOption["field"], order: "asc" };
		});
	}, []);

	const columns: TableColumn<RowItem>[] = [
		nColumn,
		numberColumn,
		expandColumn,
		{
			key: "title",
			label: "문서 제목",
			sortKey: "title",
			width: "minmax(120px, 1fr)",
			render: (item) => {
				const row = item as RowItem;
				const isFavorite = favoriteStatus.get(item.id) || false;
				const sourceLabel = getSourceLabel(item.originalUrl);
				return (
					<div
						style={{
							display: "flex",
							alignItems: "center",
							gap: "4px",
							paddingLeft: item.isCopyRow ? 18 : 0,
							minWidth: 0,
							width: "100%",
							overflow: "hidden",
						}}
					>
						{!item.isCopyRow && (
							<button
								type="button"
								className="lb-fav-star-btn"
								onClick={(e) => handleToggleFavorite(item, e)}
								aria-label={isFavorite ? "찜 해제" : "찜 추가"}
								style={{
									background: "none",
									border: "none",
									cursor: "pointer",
									padding: 0,
									margin: 0,
									display: "inline-flex",
									alignItems: "center",
									justifyContent: "center",
									width: 22,
									height: 22,
									flexShrink: 0,
									color: isFavorite ? "#E6B800" : "#B0B0B0",
									transition: "color 0.15s ease",
									borderRadius: "4px",
									outline: "none",
									boxShadow: "none",
								}}
								title={isFavorite ? "찜 해제" : "찜 추가"}
							>
								<Star
									size={13}
									strokeWidth={isFavorite ? 0 : 1.75}
									fill={isFavorite ? "currentColor" : "none"}
									aria-hidden
								/>
							</button>
						)}
						<span
							style={{
								fontWeight: item.isCopyRow ? 400 : 500,
								color: "#000000",
								fontSize: "12px",
								minWidth: 0,
								flex: "1 1 0",
								display: "block",
								whiteSpace: "nowrap",
								overflow: "hidden",
								textOverflow: "ellipsis",
								lineHeight: 1.3,
							}}
							title={item.title}
						>
							{item.title}
						</span>
						{!row.isLoadingRow && sourceLabel && (
							<span
								style={{
									display: "inline-block",
									padding: "2px 5px",
									borderRadius: "4px",
									fontSize: "10px",
									fontWeight: 600,
									backgroundColor:
										sourceLabel === "기타" ? "#F3F4F6" : "#E6F0FF",
									color: sourceLabel === "기타" ? "#6B7280" : "#1D4ED8",
									flexShrink: 0,
									lineHeight: 1.2,
									alignSelf: "flex-start",
								}}
								title={item.originalUrl || "원문 URL 없음"}
							>
								{sourceLabel}
							</span>
						)}
						{item.isCopyRow && !(item as RowItem).isLoadingRow && (
							<span
								style={{
									fontSize: "10px",
									color: colors.secondaryText,
									flexShrink: 0,
								}}
							>
								(편집본)
							</span>
						)}
					</div>
				);
			},
		},
		{
			key: "status",
			label: "상태",
			width: "minmax(3.75rem, max-content)",
			render: (item) => {
				const row = item as RowItem;
				if (row.isLoadingRow)
					return (
						<span style={{ color: colors.secondaryText, fontSize: "12px" }}>
							-
						</span>
					);
				const wrapStatus = (inner: React.ReactNode) => (
					<div
						style={{
							display: "flex",
							flexWrap: "wrap",
							gap: "3px",
							alignItems: "center",
						}}
					>
						{inner}
						{renderAdminSessionBadge(row)}
					</div>
				);
				if (!item.isCopyRow) {
					const showMyTranslationBadge = isMySourceInTranslation(item.id);
					return wrapStatus(
						<>
							<span
								style={{
									display: "inline-block",
									padding: "2px 5px",
									borderRadius: "4px",
									fontSize: "10px",
									fontWeight: 500,
									backgroundColor: "#E8E6F0",
									color: "#5B5694",
								}}
							>
								원문
							</span>
							{showMyTranslationBadge && (
								<span
									title="내가 현재 편집 중인 글이 있습니다."
									style={{
										display: "inline-block",
										padding: "2px 5px",
										borderRadius: "4px",
										fontSize: "10px",
										fontWeight: 600,
										backgroundColor: "#FFF3E0",
										color: "#E65100",
									}}
								>
									내 편집
								</span>
							)}
						</>,
					);
				}
				if (row.hasHandoverRequest) {
					return wrapStatus(
						<>
							<StatusBadge status={item.status} compact />
							<button
								type="button"
								onClick={(e) => {
									e.stopPropagation();
									setHandoverPreviewRow(row);
								}}
								title={
									row.latestHandover?.memo
										? `메모 확인: ${row.latestHandover.memo}`
										: "메모 확인"
								}
								style={{
									display: "inline-flex",
									alignItems: "center",
									gap: "3px",
									padding: "2px 6px",
									borderRadius: "4px",
									fontSize: "10px",
									fontWeight: 600,
									backgroundColor: "#E8F5E9",
									color: "#2E7D32",
									border: "1px solid #A5D6A7",
									cursor: "pointer",
								}}
							>
								메모 확인
							</button>
						</>,
					);
				}
				return wrapStatus(<StatusBadge status={item.status} compact />);
			},
		},
		{
			key: "category",
			label: "카테고리",
			width: "minmax(4.25rem, 7.5rem)",
			render: (item) => (
				<span
					style={{
						color: colors.primaryText,
						fontSize: "11px",
						display: "block",
						minWidth: 0,
						overflow: "hidden",
						textOverflow: "ellipsis",
						whiteSpace: "nowrap",
					}}
					title={
						(item as RowItem).isLoadingRow ? undefined : (item.category ?? "-")
					}
				>
					{(item as RowItem).isLoadingRow ? "-" : (item.category ?? "-")}
				</span>
			),
		},
		{
			key: "estimatedLength",
			label: "예상 분량",
			sortKey: "estimatedLength",
			width: "minmax(4.75rem, max-content)",
			align: "right",
			render: (item) => (
				<span style={{ color: colors.primaryText, fontSize: "12px" }}>
					{(item as RowItem).isLoadingRow
						? "-"
						: item.estimatedLength
							? `${item.estimatedLength.toLocaleString()}자`
							: "-"}
				</span>
			),
		},
		{
			key: "lastModified",
			label: "최근 수정",
			sortKey: "lastModified",
			width: "minmax(9rem, max-content)",
			align: "right",
			render: (item) => (
				<span style={{ color: colors.primaryText, fontSize: "12px" }}>
					{(item as RowItem).isLoadingRow ? "-" : item.lastModified || "-"}
				</span>
			),
		},
		{
			key: "currentWorker",
			label: "편집자",
			width: "minmax(3.75rem, max-content)",
			render: (item) => {
				if (!item.isCopyRow || (item as RowItem).isLoadingRow)
					return (
						<span style={{ color: colors.secondaryText, fontSize: "12px" }}>
							-
						</span>
					);
				return (
					<span
						style={{
							color:
								item.status === "IN_TRANSLATION"
									? "#FF6B00"
									: colors.primaryText,
							fontSize: "12px",
							fontWeight: item.status === "IN_TRANSLATION" ? 500 : 400,
						}}
					>
						{item.currentWorker || "-"}
					</span>
				);
			},
		},
		{
			key: "currentVersion",
			label: "현재 버전",
			width: "minmax(3.5rem, max-content)",
			align: "right",
			render: (item) => {
				if ((item as RowItem).isLoadingRow)
					return (
						<span style={{ color: colors.secondaryText, fontSize: "12px" }}>
							-
						</span>
					);
				if (!item.isCopyRow) {
					return (
						<span
							style={{ color: colors.primaryText, fontSize: "12px" }}
							title="AI 초벌본(v1)입니다. 편집이 시작되면 v2, v3 순으로 기록됩니다."
						>
							v1
						</span>
					);
				}
				return (
					<span style={{ color: colors.primaryText, fontSize: "12px" }}>
						{formatTranslationListVersionLabel(
							item.isFinal,
							item.currentVersionNumber ?? null,
							item.userFacingVersionNumber,
						)}
					</span>
				);
			},
		},
		{
			key: "action",
			label: "액션",
			width: "minmax(13rem, max-content)",
			align: "right",
			render: (item) => {
				if ((item as RowItem).isLoadingRow)
					return (
						<span style={{ color: colors.secondaryText, fontSize: "12px" }}>
							-
						</span>
					);
				// 원문 행: 화면 기준 v1(초벌)부터. 복사본은 수동 저장 시 v2부터 순차 증가.
				const row = item as RowItem;
				const isSourceRow = !item.isCopyRow && !row.isLoadingRow;
				const activeCopyId = row.adminSessionCopyDocumentId ?? null;
				const hasInAppSession =
					!!row.adminTranslationSessionActive && activeCopyId != null;
				const uid = user?.id != null ? Number(user.id) : Number.NaN;
				const sessionOwnerId =
					row.adminSessionUser?.id != null
						? Number(row.adminSessionUser.id)
						: Number.NaN;
				const isSessionOwner =
					hasInAppSession &&
					!Number.isNaN(uid) &&
					!Number.isNaN(sessionOwnerId) &&
					uid === sessionOwnerId;
				/** 세션이 특정 복사본에만 걸려 있을 때: 원문은 번역 시작만, 해당 복사본 행만 이어하기 등 잠금 */
				const adminEditLocked =
					hasInAppSession &&
					!isSessionOwner &&
					(isSourceRow ||
						(item.isCopyRow && Number(row.id) === Number(activeCopyId)));
				const hasMyActiveCopyOnSource =
					isSourceRow && isMySourceInTranslation(item.id);
				const showStartBtn =
					isSourceRow && !hasMyActiveCopyOnSource && !adminEditLocked;
				const showSourceResumeMyBtn =
					isSourceRow && hasMyActiveCopyOnSource && !adminEditLocked;
				const isMyCopy =
					item.isCopyRow && Number(row.createdById) === Number(user?.id);
				const showResumeBtn = isMyCopy && !adminEditLocked;
				const showAbandonBtn =
					isMyCopy &&
					item.status === DocumentState.IN_TRANSLATION &&
					!adminEditLocked;
				const showTakeoverCopyBtn =
					item.isCopyRow && !isMyCopy && !adminEditLocked;
				const showAdminDirectEditBtn =
					item.isCopyRow && isAdmin && !isMyCopy && !adminEditLocked;

				return (
					<div
						style={{
							display: "flex",
							gap: "6px",
							alignItems: "center",
							justifyContent: "flex-end",
							flexWrap: "nowrap",
						}}
					>
						<Button
							variant="secondary"
							onClick={(e) => {
								if (e) e.stopPropagation();
								handleViewDetail(item);
							}}
							style={{ fontSize: "12px", padding: "6px 12px" }}
						>
							상세보기
						</Button>
						{showStartBtn && (
							<Button
								variant="primary"
								onClick={(e) => {
									if (e) e.stopPropagation();
									handleStartTranslation(item);
								}}
								title="이 글의 편집을 처음부터 새로 시작합니다"
								style={{ fontSize: "12px", padding: "6px 12px" }}
							>
								편집 시작
							</Button>
						)}
						{showSourceResumeMyBtn && (
							<Button
								variant="primary"
								onClick={(e) => {
									if (e) e.stopPropagation();
									handleResumeMyTranslationFromSource(item);
								}}
								title="내가 편집하던 글로 바로 이동합니다"
								style={{ fontSize: "12px", padding: "6px 12px" }}
							>
								내 편집 이어하기
							</Button>
						)}
						{showResumeBtn && (
							<Button
								variant="primary"
								onClick={(e) => {
									if (e) e.stopPropagation();
									navigate(`/translations/${item.id}/work`, {
										state: { from: "/translations/pending" },
									});
								}}
								title="내가 편집 중인 이 글을 계속 다듬습니다"
								style={{ fontSize: "12px", padding: "6px 12px" }}
							>
								이어하기
							</Button>
						)}
						{showAbandonBtn && (
							<Button
								variant="secondary"
								onClick={(e) => {
									if (e) e.stopPropagation();
									setAbandonTargetRow(row);
								}}
								title="편집 중이던 내 글을 취소하고 지웁니다"
								style={{
									fontSize: "12px",
									padding: "6px 10px",
									color: "#B91C1C",
									borderColor: "#FCA5A5",
								}}
							>
								작업 중단
							</Button>
						)}
						{showTakeoverCopyBtn && (
							<Button
								variant="primary"
								onClick={(e) => {
									if (e) e.stopPropagation();
									setActionConfirmModal({ type: "takeover", row });
								}}
								title="다른 분이 편집한 내용을 이어서 내 이름으로 계속 편집합니다"
								style={{ fontSize: "12px", padding: "6px 12px" }}
							>
								이어받기
							</Button>
						)}
						{showAdminDirectEditBtn && (
							<Button
								variant="secondary"
								onClick={(e) => {
									if (e) e.stopPropagation();
									setActionConfirmModal({ type: "directEdit", row });
								}}
								title="관리자 전용: 새 글을 만들지 않고 이 분의 편집본을 바로 수정합니다"
								style={{ fontSize: "12px", padding: "6px 10px" }}
							>
								직접 편집
							</Button>
						)}
					</div>
				);
			},
		},
	];

	return (
		<div
			style={{
				padding: "1.25% 2%",
				backgroundColor: colors.primaryBackground,
				minHeight: "100vh",
				width: "100%",
				maxWidth: "100%",
				minWidth: 0,
				boxSizing: "border-box",
			}}
		>
			<style>{`
        .lb-fav-star-btn {
          -webkit-tap-highlight-color: transparent;
          overflow: hidden;
        }
        .lb-fav-star-btn:focus,
        .lb-fav-star-btn:focus-visible {
          outline: none;
          box-shadow: none;
        }
      `}</style>
			<div
				style={{
					width: "100%",
					maxWidth: "100%",
					minWidth: 0,
					marginLeft: "auto",
					marginRight: "auto",
					boxSizing: "border-box",
				}}
			>
				<h1
					style={{
						fontSize: "clamp(1.1rem, 1.35vw, 1.35rem)",
						fontWeight: 600,
						color: "#000000",
						marginBottom: "1.25%",
					}}
				>
					편집 목록
				</h1>
				<div
					style={{
						fontSize: "clamp(0.78rem, 0.92vw, 0.85rem)",
						color: colors.secondaryText,
						marginBottom: "1%",
						padding: "10px 14px",
						backgroundColor: "#F8F9FA",
						border: `1px solid ${colors.border}`,
						borderRadius: "8px",
						lineHeight: 1.55,
					}}
				>
					<div>
						<strong style={{ color: "#111827" }}>편집 시작</strong>: 처음부터 내 편집을 새로 시작합니다 (한 글당 하나씩 진행할 수 있어요) ·{" "}
						<strong style={{ color: "#111827" }}>내 편집 이어하기</strong>: 내가 편집하던 글로 바로 돌아갑니다 ·{" "}
						<strong style={{ color: "#111827" }}>이어받기</strong>: 글을 펼쳐 다른 분이 편집한 내용을 이어서 편집합니다.
					</div>
				</div>

				{/* 빠른 보기 탭: 미편집 / 내가 편집 중 / 타인이 편집 중 / 전체 */}
				<div
					role="tablist"
					aria-label="문서 빠른 보기"
					style={{
						display: "flex",
						alignItems: "center",
						gap: "8px",
						marginBottom: "1%",
						flexWrap: "wrap",
					}}
				>
					{(
						[
							{
								key: "untranslated",
								label: "미편집 문서",
								count: quickTabCounts.untranslated,
								desc: "아직 아무도 편집을 시작하지 않은 문서",
							},
							{
								key: "mine",
								label: "내가 편집 중",
								count: quickTabCounts.mine,
								desc: "내가 편집 진행 중인 문서",
							},
							{
								key: "others",
								label: "타인이 편집 중",
								count: quickTabCounts.others,
								desc: "다른 사람이 편집 진행 중인 문서",
							},
							{
								key: "all",
								label: "전체 보기",
								count: quickTabCounts.all,
								desc: "모든 원문과 진행 버전 확인",
							},
						] as const
					).map((tab) => {
						const active = quickTab === tab.key;
						return (
							<button
								key={tab.key}
								type="button"
								role="tab"
								aria-selected={active}
								title={tab.desc}
								onClick={() => {
									hasAutoSelectedTabRef.current = true;
									setQuickTab(tab.key);
								}}
								style={{
									display: "inline-flex",
									alignItems: "center",
									gap: "6px",
									padding: "7px 14px",
									borderRadius: "8px",
									fontSize: "13px",
									fontWeight: active ? 600 : 500,
									cursor: "pointer",
									border: active
										? "1px solid #1F2937"
										: `1px solid ${colors.border}`,
									backgroundColor: active ? "#1F2937" : colors.surface,
									color: active ? "#FFFFFF" : colors.primaryText,
									transition: "all 0.15s ease",
								}}
							>
								<span>{tab.label}</span>
								<span
									style={{
										fontSize: "11px",
										fontWeight: 600,
										padding: "1px 6px",
										borderRadius: "999px",
										backgroundColor: active
											? "rgba(255,255,255,0.2)"
											: "#F3F4F6",
										color: active ? "#FFFFFF" : colors.secondaryText,
									}}
								>
									{tab.count}
								</span>
							</button>
						);
					})}
				</div>

				{/* 필터: 1행 = 왼쪽 카테고리(스크롤) · 오른쪽 상태(고정) | 2행 = 소분류 */}
				<div
					style={{
						backgroundColor: colors.surface,
						border: `1px solid ${colors.border}`,
						borderRadius: "8px",
						padding: "1% 1.25%",
						marginBottom: "1.25%",
						display: "flex",
						flexDirection: "column",
						gap: "10px",
						minWidth: 0,
						width: "100%",
						boxSizing: "border-box",
					}}
				>
					<div
						style={{
							width: "100%",
							minWidth: 0,
							overflowX: "auto",
							overflowY: "hidden",
							WebkitOverflowScrolling: "touch",
							scrollbarWidth: "thin",
						}}
					>
						<div
							style={{
								display: "flex",
								flexDirection: "row",
								alignItems: "center",
								width: "100%",
								minWidth: 0,
								gap: 0,
							}}
						>
							{/* 왼쪽: 카테고리 — 남는 폭만 쓰고 칩은 가로 스크롤 */}
							<div
								style={{
									display: "flex",
									alignItems: "center",
									gap: "8px",
									flex: "1 1 0",
									minWidth: 0,
								}}
							>
								<span
									style={{
										fontSize: "11px",
										fontWeight: 600,
										color: colors.secondaryText,
										flexShrink: 0,
										whiteSpace: "nowrap",
									}}
								>
									카테고리
								</span>
								<div
									style={{
										flex: "1 1 0",
										minWidth: 0,
										overflowX: "auto",
										overflowY: "hidden",
										WebkitOverflowScrolling: "touch",
										scrollbarWidth: "thin",
										paddingBottom: "2px",
									}}
								>
									<div
										role="tablist"
										aria-label="카테고리 대분류"
										style={{
											display: "inline-flex",
											gap: "5px",
											flexWrap: "nowrap",
											padding: "1px 0",
										}}
									>
										<button
											type="button"
											role="tab"
											aria-selected={selectedCategoryMajor === "전체"}
											onClick={() => {
												setSelectedCategoryMajor("전체");
												setSelectedCategoryMinor("전체");
											}}
											style={{
												padding: "4px 9px",
												fontSize: "12px",
												borderRadius: "999px",
												cursor: "pointer",
												fontWeight:
													selectedCategoryMajor === "전체" ? 600 : 500,
												fontFamily: "system-ui, Pretendard, sans-serif",
												border:
													selectedCategoryMajor === "전체"
														? "1px solid #374151"
														: `1px solid ${colors.border}`,
												backgroundColor:
													selectedCategoryMajor === "전체"
														? "#374151"
														: colors.surface,
												color:
													selectedCategoryMajor === "전체"
														? "#FFFFFF"
														: colors.primaryText,
												flexShrink: 0,
												whiteSpace: "nowrap",
												lineHeight: 1.2,
											}}
										>
											전체
										</button>
										{categoryMajorOptions.map((major) => {
											const on = selectedCategoryMajor === major;
											return (
												<button
													key={major}
													type="button"
													role="tab"
													aria-selected={on}
													onClick={() => {
														setSelectedCategoryMajor(major);
														setSelectedCategoryMinor("전체");
													}}
													style={{
														padding: "4px 9px",
														fontSize: "12px",
														borderRadius: "999px",
														cursor: "pointer",
														fontWeight: on ? 600 : 500,
														fontFamily: "system-ui, Pretendard, sans-serif",
														border: on
															? "1px solid #4b5563"
															: `1px solid ${colors.border}`,
														backgroundColor: on ? "#E5E7EB" : colors.surface,
														color: on ? "#111827" : colors.primaryText,
														flexShrink: 0,
														whiteSpace: "nowrap",
														lineHeight: 1.2,
													}}
												>
													{major}
												</button>
											);
										})}
									</div>
								</div>
								<div
									style={{
										display: "inline-flex",
										alignItems: "center",
										gap: "6px",
										flexShrink: 0,
									}}
								>
									<span
										style={{
											fontSize: "11px",
											fontWeight: 600,
											color: colors.secondaryText,
											whiteSpace: "nowrap",
										}}
									>
										사이트
									</span>
									<select
										value={selectedSourceLabel}
										onChange={(e) => setSelectedSourceLabel(e.target.value)}
										aria-label="사이트 필터"
										style={{
											height: "26px",
											padding: "0 6px",
											borderRadius: "6px",
											border: `1px solid ${colors.border}`,
											backgroundColor: colors.surface,
											color: colors.primaryText,
											fontSize: "12px",
											fontWeight: 500,
											minWidth: "88px",
											outline: "none",
										}}
									>
										<option value="전체">전체</option>
										{sourceLabelOptions.map((label) => (
											<option key={label} value={label}>
												{label}
											</option>
										))}
									</select>
								</div>
							</div>

							{/* 오른쪽: 구분선 + 상태 — 카테고리와 띄워서 우측 정렬 */}
							<div
								style={{
									display: "flex",
									alignItems: "center",
									gap: "10px",
									flexShrink: 0,
									marginLeft: "2.5%",
									paddingLeft: "1.5%",
									borderLeft: `1px solid ${colors.border}`,
								}}
							>
								<span
									style={{
										fontSize: "11px",
										fontWeight: 600,
										color: colors.secondaryText,
										flexShrink: 0,
										whiteSpace: "nowrap",
									}}
								>
									상태
								</span>
								<div
									role="group"
									aria-label="문서 상태 필터 (다중 선택)"
									style={{
										display: "flex",
										gap: "5px",
										flexWrap: "nowrap",
										alignItems: "center",
										flexShrink: 0,
									}}
								>
									<button
										type="button"
										onClick={() => setSelectedStatuses([])}
										title="모든 상태 표시"
										style={{
											padding: "4px 10px",
											fontSize: "12px",
											borderRadius: "999px",
											cursor: "pointer",
											fontWeight: selectedStatuses.length === 0 ? 600 : 400,
											fontFamily: "system-ui, Pretendard, sans-serif",
											border:
												selectedStatuses.length === 0
													? "1px solid #696969"
													: `1px solid ${colors.border}`,
											backgroundColor:
												selectedStatuses.length === 0
													? "#696969"
													: colors.surface,
											color:
												selectedStatuses.length === 0
													? "#FFFFFF"
													: colors.primaryText,
											flexShrink: 0,
											whiteSpace: "nowrap",
											lineHeight: 1.2,
										}}
									>
										전체
									</button>
									{DOCUMENT_STATUS_ORDER.map((st) => {
										const on = selectedStatuses.includes(st);
										const stStyle = DOCUMENT_STATUS_STYLES[st];
										return (
											<button
												key={st}
												type="button"
												onClick={() => toggleStatusFilter(st)}
												title={on ? "선택 해제" : "선택 추가"}
												style={{
													padding: "4px 10px",
													fontSize: "12px",
													borderRadius: "999px",
													cursor: "pointer",
													fontWeight: on ? 600 : 500,
													fontFamily: "system-ui, Pretendard, sans-serif",
													border: on
														? `1px solid ${stStyle.text}`
														: `1px solid ${colors.border}`,
													backgroundColor: on ? stStyle.bg : colors.surface,
													color: stStyle.text,
													opacity: on ? 1 : 0.85,
													boxShadow: on
														? `inset 0 0 0 1px ${stStyle.text}40`
														: undefined,
													flexShrink: 0,
													whiteSpace: "nowrap",
													lineHeight: 1.2,
												}}
											>
												{DOCUMENT_STATUS_LABELS[st]}
											</button>
										);
									})}
								</div>
							</div>
						</div>
					</div>
					{selectedCategoryMajor !== "전체" &&
						categoryMinorOptions.length > 0 && (
							<div
								style={{
									display: "flex",
									alignItems: "flex-start",
									gap: "8px",
									width: "100%",
									minWidth: 0,
								}}
							>
								<span
									style={{
										fontSize: "11px",
										fontWeight: 600,
										flexShrink: 0,
										whiteSpace: "nowrap",
										visibility: "hidden",
										userSelect: "none",
									}}
									aria-hidden
								>
									카테고리
								</span>
								<div
									style={{
										display: "flex",
										flexDirection: "column",
										gap: "6px",
										flex: 1,
										minWidth: 0,
									}}
								>
									<span
										style={{
											fontSize: "11px",
											fontWeight: 600,
											color: colors.secondaryText,
										}}
									>
										소분류
									</span>
									<div
										role="group"
										aria-label="카테고리 소분류"
										style={{
											display: "flex",
											flexWrap: "wrap",
											gap: "6px",
											alignItems: "center",
										}}
									>
										<button
											type="button"
											onClick={() => setSelectedCategoryMinor("전체")}
											style={{
												padding: "4px 9px",
												fontSize: "11px",
												borderRadius: "8px",
												cursor: "pointer",
												fontWeight:
													selectedCategoryMinor === "전체" ? 600 : 500,
												fontFamily: "system-ui, Pretendard, sans-serif",
												border:
													selectedCategoryMinor === "전체"
														? "1px solid #6b7280"
														: `1px solid ${colors.border}`,
												backgroundColor:
													selectedCategoryMinor === "전체"
														? "#F3F4F6"
														: colors.surface,
												color: "#111827",
												lineHeight: 1.2,
											}}
										>
											전체
										</button>
										{categoryMinorOptions.map((minor) => {
											const on = selectedCategoryMinor === minor;
											return (
												<button
													key={minor}
													type="button"
													onClick={() => setSelectedCategoryMinor(minor)}
													style={{
														padding: "4px 9px",
														fontSize: "11px",
														borderRadius: "8px",
														cursor: "pointer",
														fontWeight: on ? 600 : 500,
														fontFamily: "system-ui, Pretendard, sans-serif",
														border: on
															? "1px solid #2563eb"
															: `1px solid ${colors.border}`,
														backgroundColor: on ? "#EFF6FF" : colors.surface,
														color: on ? "#1d4ed8" : colors.primaryText,
														lineHeight: 1.2,
													}}
												>
													{minor}
												</button>
											);
										})}
									</div>
								</div>
							</div>
						)}
				</div>

				{/* 에러 메시지 */}
				{error && (
					<div
						style={{
							padding: "1.25% 1.5%",
							marginBottom: "1.25%",
							backgroundColor: "#F5F5F5",
							border: `1px solid ${colors.border}`,
							borderRadius: "8px",
							color: colors.primaryText,
							fontSize: "clamp(0.8rem, 0.95vw, 0.875rem)",
						}}
					>
						⚠️ {error}
					</div>
				)}

				{/* 테이블 */}
				{loading ||
					(isCopyFilterMode &&
						!copyFilterPrefetchDone &&
						categoryFilteredAndSortedDocuments.length > 0) ? (
					<div
						style={{
							padding: "4% 2%",
							textAlign: "center",
							color: colors.primaryText,
							fontSize: "clamp(0.8rem, 0.95vw, 0.875rem)",
						}}
					>
						{loading ? "로딩 중..." : "편집 목록을 불러오는 중…"}
					</div>
				) : (
					<Table
						fitWidth
						columnGap="0.35rem"
						columns={columns}
						data={tableData}
						onRowClick={(item) => {
							if ((item as RowItem).isLoadingRow) return;
							if (item.isCopyRow) {
								handleViewDetail(item);
							} else if (!isCopyFilterMode) {
								toggleSourceExpand(item.id);
							}
						}}
						getRowStyle={(item) => {
							const row = item as RowItem;
							if (row.isLoadingRow) {
								return {
									backgroundColor: "#E8E8E8",
									borderLeft: "4px solid #B0B0B0",
								};
							}
							if (row.isCopyRow) {
								return {
									backgroundColor: "#E0E0E0",
									borderLeft: "4px solid #909090",
								};
							}
							if (isCopyFilterMode || expandedSourceIds.has(row.id)) {
								return {
									backgroundColor: "#F0F0F0",
									borderLeft: "3px solid #707070",
								};
							}
							return {};
						}}
						getRowHoverStyle={(item) => {
							const row = item as RowItem;
							if (row.isCopyRow || row.isLoadingRow)
								return { backgroundColor: "#C8C8C8" };
							return undefined;
						}}
						emptyMessage={
							quickTab === "untranslated"
								? "현재 미편집 문서가 없습니다. '타인이 편집 중'이나 '전체 보기' 탭에서 진행 중인 문서를 이어받거나 확인해 보세요."
								: quickTab === "mine"
									? "현재 편집 중인 내 문서가 없습니다. '미편집 문서'나 '전체 보기'에서 편집을 시작해 보세요."
									: quickTab === "others"
										? "현재 다른 사람이 편집 중인 문서가 없습니다."
										: "표시할 문서가 없습니다. 필터 조건을 확인해 주세요."
						}
						sortField={sortOption.field}
						sortOrder={sortOption.order}
						onColumnSort={handleColumnSort}
						plainRowStyle
					/>
				)}
			</div>

			{/* 1인 1원문 중복 안내 및 선택 모달 */}
			{duplicateModal && (
				<div
					style={{
						position: "fixed",
						inset: 0,
						backgroundColor: "rgba(0, 0, 0, 0.45)",
						display: "flex",
						alignItems: "center",
						justifyContent: "center",
						zIndex: 1100,
						padding: "16px",
					}}
					onClick={() => !replaceSubmitting && setDuplicateModal(null)}
				>
					<div
						style={{
							backgroundColor: colors.surface,
							borderRadius: "10px",
							border: `1px solid ${colors.border}`,
							width: "480px",
							maxWidth: "100%",
							padding: "22px",
							boxShadow: "0 12px 32px rgba(0,0,0,0.16)",
						}}
						onClick={(e) => e.stopPropagation()}
					>
						<h3
							style={{
								fontSize: "16px",
								fontWeight: 600,
								color: "#111827",
								marginBottom: "10px",
							}}
						>
							이미 편집 중인 내 글이 있습니다
						</h3>
						<p
							style={{
								fontSize: "13px",
								color: colors.secondaryText,
								lineHeight: 1.6,
								marginBottom: "16px",
							}}
						>
							같은 글은 <strong>한 번에 하나씩만</strong> 편집할 수 있어요.
							{duplicateModal.mode === "continue"
								? " 선택한 다른 분의 편집본을 이어받으려면, 먼저 내가 편집하던 글을 비워야 합니다."
								: " 처음부터 새로 편집하려면, 먼저 내가 편집하던 글을 비워야 합니다."}
						</p>
						<div
							style={{
								padding: "10px 12px",
								borderRadius: "6px",
								backgroundColor: "#F9FAFB",
								border: `1px solid ${colors.border}`,
								fontSize: "12px",
								color: "#374151",
								marginBottom: "18px",
							}}
						>
							내가 편집 중인 글: <strong>{duplicateModal.existingCopyTitle}</strong>
						</div>
						<div
							style={{
								display: "flex",
								flexDirection: "column",
								gap: "8px",
							}}
						>
							<Button
								variant="primary"
								onClick={() => {
									const id = duplicateModal.existingCopyId;
									setDuplicateModal(null);
									navigate(`/translations/${id}/work`, {
										state: { from: "/translations/pending" },
									});
								}}
								disabled={replaceSubmitting}
								style={{ width: "100%", fontSize: "13px", padding: "9px 12px" }}
							>
								내가 편집하던 글 이어하기
							</Button>
							<Button
								variant="secondary"
								onClick={handleConfirmReplaceAndProceed}
								disabled={replaceSubmitting}
								style={{
									width: "100%",
									fontSize: "13px",
									padding: "9px 12px",
									color: "#B91C1C",
									borderColor: "#FCA5A5",
								}}
							>
								{replaceSubmitting
									? "처리 중..."
									: duplicateModal.mode === "continue"
										? "내 글 지우고 이 편집본 이어받기"
										: "내 글 지우고 처음부터 새로 편집하기"}
							</Button>
							<Button
								variant="secondary"
								onClick={() => setDuplicateModal(null)}
								disabled={replaceSubmitting}
								style={{ width: "100%", fontSize: "12px", padding: "7px 12px" }}
							>
								취소
							</Button>
						</div>
					</div>
				</div>
			)}

			{/* 인계 메모 미리보기 모달 */}
			{handoverPreviewRow && handoverPreviewRow.latestHandover && (
				<div
					style={{
						position: "fixed",
						inset: 0,
						backgroundColor: "rgba(0, 0, 0, 0.45)",
						display: "flex",
						alignItems: "center",
						justifyContent: "center",
						zIndex: 1100,
						padding: "16px",
					}}
					onClick={() => setHandoverPreviewRow(null)}
				>
					<div
						style={{
							backgroundColor: colors.surface,
							borderRadius: "10px",
							border: `1px solid ${colors.border}`,
							width: "480px",
							maxWidth: "100%",
							padding: "22px",
							boxShadow: "0 12px 32px rgba(0,0,0,0.16)",
						}}
						onClick={(e) => e.stopPropagation()}
					>
						<h3
							style={{
								fontSize: "16px",
								fontWeight: 600,
								color: "#111827",
								marginBottom: "14px",
							}}
						>
							메모 확인
						</h3>
						<div
							style={{
								display: "flex",
								flexDirection: "column",
								gap: "12px",
								marginBottom: "18px",
								fontSize: "13px",
							}}
						>
							{handoverPreviewRow.latestHandover.handedOverBy && (
								<div style={{ color: colors.secondaryText }}>
									작성자:{" "}
									<strong style={{ color: "#111827" }}>
										{handoverPreviewRow.latestHandover.handedOverBy.name}
									</strong>
									{handoverPreviewRow.latestHandover.handedOverAt && (
										<span>
											{" "}
											·{" "}
											{new Date(
												handoverPreviewRow.latestHandover.handedOverAt,
											).toLocaleString("ko-KR")}
										</span>
									)}
								</div>
							)}
							<div>
								<div
									style={{
										fontSize: "12px",
										fontWeight: 600,
										color: colors.secondaryText,
										marginBottom: "4px",
									}}
								>
									남은 작업 / 참고 메모
								</div>
								<div
									style={{
										padding: "10px 12px",
										borderRadius: "6px",
										backgroundColor: "#FFFBEB",
										border: "1px solid #FDE68A",
										whiteSpace: "pre-wrap",
										lineHeight: 1.55,
										color: "#111827",
									}}
								>
									{handoverPreviewRow.latestHandover.memo}
								</div>
							</div>
							{handoverPreviewRow.latestHandover.terms && (
								<div>
									<div
										style={{
											fontSize: "12px",
											fontWeight: 600,
											color: colors.secondaryText,
											marginBottom: "4px",
										}}
									>
										주의 용어 / 표현
									</div>
									<div
										style={{
											padding: "10px 12px",
											borderRadius: "6px",
											backgroundColor: "#F9FAFB",
											border: `1px solid ${colors.border}`,
											whiteSpace: "pre-wrap",
											lineHeight: 1.55,
											color: "#111827",
										}}
									>
										{handoverPreviewRow.latestHandover.terms}
									</div>
								</div>
							)}
						</div>
						<div
							style={{
								display: "flex",
								justifyContent: "flex-end",
								gap: "8px",
							}}
						>
							<Button
								variant="secondary"
								onClick={() => setHandoverPreviewRow(null)}
								style={{ fontSize: "12px" }}
							>
								닫기
							</Button>
							{Number(handoverPreviewRow.createdById) !== Number(user?.id) && (
								<Button
									variant="primary"
									onClick={() => {
										const target = handoverPreviewRow;
										setHandoverPreviewRow(null);
										handleContinueTranslation(target);
									}}
									style={{ fontSize: "12px" }}
								>
									이 버전 이어받기
								</Button>
							)}
						</div>
					</div>
				</div>
			)}

			{/* 이어받기 / 직접 편집 확인 및 설명 모달 */}
			{actionConfirmModal && (
				<div
					style={{
						position: "fixed",
						inset: 0,
						backgroundColor: "rgba(0, 0, 0, 0.45)",
						display: "flex",
						alignItems: "center",
						justifyContent: "center",
						zIndex: 1100,
						padding: "16px",
					}}
					onClick={() => setActionConfirmModal(null)}
				>
					<div
						style={{
							backgroundColor: colors.surface,
							borderRadius: "10px",
							border: `1px solid ${colors.border}`,
							width: "480px",
							maxWidth: "100%",
							padding: "22px",
							boxShadow: "0 12px 32px rgba(0,0,0,0.16)",
						}}
						onClick={(e) => e.stopPropagation()}
					>
						<h3
							style={{
								fontSize: "16px",
								fontWeight: 600,
								color: "#111827",
								marginBottom: "10px",
							}}
						>
							{actionConfirmModal.type === "takeover"
								? "이 편집본을 이어서 편집할까요?"
								: "다른 분의 편집본을 바로 수정할까요?"}
						</h3>
						<div
							style={{
								padding: "10px 12px",
								borderRadius: "6px",
								backgroundColor: "#F9FAFB",
								border: `1px solid ${colors.border}`,
								fontSize: "12px",
								color: "#374151",
								marginBottom: "14px",
							}}
						>
							<div>
								글 제목: <strong>{actionConfirmModal.row.title}</strong>
							</div>
							{actionConfirmModal.row.currentWorker && (
								<div style={{ marginTop: "4px", color: colors.secondaryText }}>
									편집자: <strong>{actionConfirmModal.row.currentWorker}</strong>
								</div>
							)}
						</div>
						{actionConfirmModal.type === "takeover" ? (
							<div
								style={{
									fontSize: "13px",
									color: colors.secondaryText,
									lineHeight: 1.6,
									marginBottom: "18px",
								}}
							>
								<p style={{ margin: "0 0 8px 0" }}>
									• 다른 분이 편집해 둔 내용은 <strong>그대로 남고</strong>, 그 내용을 그대로 가져와{" "}
									<strong>내 이름으로 이어서 편집</strong>합니다.
								</p>
								<p style={{ margin: 0 }}>
									• 이미 이 글을 내가 따로 편집 중이었다면, 다음 화면에서 기존 글을 이어할지 새로 바꿀지 고를 수 있습니다.
								</p>
								{actionConfirmModal.row.latestHandover?.memo && (
									<div
										style={{
											marginTop: "12px",
											padding: "10px 12px",
											borderRadius: "6px",
											backgroundColor: "#FFFBEB",
											border: "1px solid #FDE68A",
											fontSize: "12px",
											color: "#92400E",
										}}
									>
										<strong>남겨진 메모:</strong>{" "}
										{actionConfirmModal.row.latestHandover.memo}
									</div>
								)}
							</div>
						) : (
							<div
								style={{
									fontSize: "13px",
									color: colors.secondaryText,
									lineHeight: 1.6,
									marginBottom: "18px",
								}}
							>
								<p style={{ margin: "0 0 8px 0" }}>
									• 새 편집본을 따로 만들지 않고{" "}
									<strong>
										{actionConfirmModal.row.currentWorker
											? `${actionConfirmModal.row.currentWorker}님이 편집 중인 글`
											: "선택한 편집본"}
									</strong>
									을 바로 열어서 수정합니다. (관리자 전용)
								</p>
								<p style={{ margin: "0 0 8px 0" }}>
									• 수정하는 동안에는 내용이 겹치지 않도록 다른 분의 저장과 제출이 잠시 막힙니다.
								</p>
								<p style={{ margin: 0 }}>
									• 원래 편집 내용을 건드리지 않고 내 버전으로 따로 작업하고 싶다면 <strong>이어받기</strong>를 눌러주세요.
								</p>
							</div>
						)}
						<div
							style={{
								display: "flex",
								justifyContent: "flex-end",
								gap: "8px",
							}}
						>
							<Button
								variant="secondary"
								onClick={() => setActionConfirmModal(null)}
								style={{ fontSize: "12px" }}
							>
								취소
							</Button>
							<Button
								variant="primary"
								onClick={() => {
									const modal = actionConfirmModal;
									setActionConfirmModal(null);
									if (modal.type === "takeover") {
										handleContinueTranslation(modal.row as RowItem);
									} else {
										navigate(`/translations/${modal.row.id}/work`, {
											state: { from: "/translations/pending" },
										});
									}
								}}
								style={{ fontSize: "12px" }}
							>
								{actionConfirmModal.type === "takeover"
									? "이어받아서 편집하기"
									: "바로 수정하기"}
							</Button>
						</div>
					</div>
				</div>
			)}

			{/* 내 작업본 중단(삭제) 확인 모달 */}
			{abandonTargetRow && (
				<div
					style={{
						position: "fixed",
						inset: 0,
						backgroundColor: "rgba(0, 0, 0, 0.45)",
						display: "flex",
						alignItems: "center",
						justifyContent: "center",
						zIndex: 1100,
						padding: "16px",
					}}
					onClick={() => !abandonLoading && setAbandonTargetRow(null)}
				>
					<div
						style={{
							backgroundColor: colors.surface,
							borderRadius: "10px",
							border: `1px solid ${colors.border}`,
							width: "440px",
							maxWidth: "100%",
							padding: "22px",
							boxShadow: "0 12px 32px rgba(0,0,0,0.16)",
						}}
						onClick={(e) => e.stopPropagation()}
					>
						<h3
							style={{
								fontSize: "16px",
								fontWeight: 600,
								color: "#111827",
								marginBottom: "10px",
							}}
						>
							편집하던 글을 중단할까요?
						</h3>
						<p
							style={{
								fontSize: "13px",
								color: colors.secondaryText,
								lineHeight: 1.6,
								marginBottom: "18px",
							}}
						>
							<strong>{abandonTargetRow.title}</strong>에서 지금까지 편집하고 저장해 둔 내 내용이 모두 지워집니다.
							중단한 뒤에는 처음부터 새로 편집하거나, 다른 분이 편집한 글을 이어받아 진행할 수 있습니다.
						</p>
						<div
							style={{
								display: "flex",
								justifyContent: "flex-end",
								gap: "8px",
							}}
						>
							<Button
								variant="secondary"
								onClick={() => setAbandonTargetRow(null)}
								disabled={abandonLoading}
								style={{ fontSize: "12px" }}
							>
								취소
							</Button>
							<Button
								variant="primary"
								onClick={handleConfirmAbandonCopy}
								disabled={abandonLoading}
								style={{
									fontSize: "12px",
									backgroundColor: "#DC2626",
									borderColor: "#DC2626",
								}}
							>
								{abandonLoading ? "중단하는 중..." : "편집 중단하기"}
							</Button>
						</div>
					</div>
				</div>
			)}
		</div>
	);
}
