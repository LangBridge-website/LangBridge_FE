import {
	useState,
	useMemo,
	useEffect,
	useCallback,
	useRef,
	type ReactNode,
} from "react";
import { useNavigate } from "react-router-dom";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Table, type TableColumn } from "../components/Table";
import {
	type DocumentListItem,
	Priority,
	type DocumentSortOption,
} from "../types/document";
import { DocumentState } from "../types/translation";
import { colors } from "../constants/designTokens";
import { Button } from "../components/Button";
import {
	documentApi,
	type DocumentResponse,
	type DocumentVersionResponse,
} from "../services/documentApi";
import { categoryApi } from "../services/categoryApi";
import { useUser } from "../contexts/UserContext";
import {
	translationWorkApi,
	type LockStatusResponse,
} from "../services/translationWorkApi";
import { UserRole } from "../types/user";
import { formatLastModifiedDate } from "../utils/dateUtils";
import { formatTranslationListVersionLabel } from "../utils/versionDisplay";
import { StatusBadge } from "../components/StatusBadge";
import {
	DOCUMENT_STATUS_LABELS,
	DOCUMENT_STATUS_ORDER,
	DOCUMENT_STATUS_STYLES,
} from "../constants/documentStatusLabels";
import {
	minorNamesForMajor,
	splitCategoryName,
	uniqueSortedMajorNames,
} from "../utils/categoryHierarchy";
import { useSourceCopyMetadata } from "../hooks/useSourceCopyMetadata";
import {
	buildCategoryMapFromList,
	resolveCategoryDisplayName,
} from "../utils/categoryDisplay";

/** 내가 작업 중: 초안(PENDING_TRANSLATION) 필터 칩 제외 — 목록에도 해당 상태 없음 */
const WORKING_PAGE_STATUS_FILTER_ORDER = DOCUMENT_STATUS_ORDER.filter(
	(st) => st !== DocumentState.PENDING_TRANSLATION,
);

/** 내가 시작한 복사본 중, 목록에 보여 줄 상태 (번역 중 ~ 게시까지) */
const MY_ASSIGNMENT_STATUSES = new Set<string>([
	"IN_TRANSLATION",
	"PENDING_REVIEW",
	"APPROVED",
	"PUBLISHED",
]);

/** 번역 중: 복사본 생성자 또는 최근 수정자가 나인 경우(관리자가 만든 복사본을 내가 이어하는 경우 포함). 그 외 단계는 내가 시작한 복사본만 */
function isMyWorkingAssignment(doc: DocumentResponse, myId: number): boolean {
	if (!MY_ASSIGNMENT_STATUSES.has(doc.status)) return false;
	if (doc.status === "IN_TRANSLATION") {
		return (
			Number(doc.createdBy?.id) === Number(myId) ||
			Number(doc.lastModifiedBy?.id) === Number(myId)
		);
	}
	return Number(doc.createdBy?.id) === Number(myId);
}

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

function calculateProgress(
	completedParagraphs: number[] | undefined,
	totalParagraphs: number,
): number {
	if (!completedParagraphs || completedParagraphs.length === 0 || totalParagraphs === 0) {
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

function countParagraphs(html: string): number {
	if (!html || html.trim().length === 0) return 0;
	try {
		const parser = new DOMParser();
		const doc = parser.parseFromString(html, "text/html");
		const body = doc.body;
		const indexedParagraphs = body.querySelectorAll("[data-paragraph-index]");
		if (indexedParagraphs.length > 0) {
			let maxIndex = -1;
			indexedParagraphs.forEach((el) => {
				const indexStr = (el as HTMLElement).getAttribute(
					"data-paragraph-index",
				);
				if (indexStr) {
					const index = Number.parseInt(indexStr, 10);
					if (!isNaN(index) && index > maxIndex) maxIndex = index;
				}
			});
			return maxIndex + 1;
		}
		const paragraphSelectors =
			"p, h1, h2, h3, h4, h5, h6, div, li, blockquote, article, section, figure, figcaption";
		const elements = body.querySelectorAll(paragraphSelectors);
		let count = 0;
		elements.forEach((el) => {
			const text = el.textContent?.trim();
			const hasImages = el.querySelectorAll("img").length > 0;
			if ((text && text.length > 0) || hasImages) count++;
		});
		return count;
	} catch {
		return 0;
	}
}

// DocumentResponse를 DocumentListItem으로 변환 (락/버전 정보 포함)
const convertToDocumentListItem = (
	doc: DocumentResponse,
	categoryMap: Map<number, string>,
	lockStatus: LockStatusResponse | null,
	originalVersion: DocumentVersionResponse | null,
	currentVersionNumber: number | null,
	userFacingVersionNumber: number | null,
): DocumentListItem => {
	let progress = 0;
	if (doc.status === "APPROVED" || doc.status === "PUBLISHED") {
		progress = 100;
	} else if (doc.status === "PENDING_REVIEW") {
		progress = 100;
	} else if (doc.status === "IN_TRANSLATION" && originalVersion?.content) {
		const totalParagraphs = countParagraphs(originalVersion.content);
		if (totalParagraphs > 0) {
			const completedCount = lockStatus?.completedParagraphs?.length || 0;
			progress = Math.round((completedCount / totalParagraphs) * 100);
		}
	}
	const category = resolveCategoryDisplayName(doc.categoryId, categoryMap);

	const item: DocumentListItem = {
		id: doc.id,
		title: doc.title,
		category,
		categoryId: doc.categoryId,
		estimatedLength: doc.estimatedLength,
		progress,
		deadline: undefined,
		priority: Priority.MEDIUM,
		status: doc.status as DocumentState,
		lastModified: doc.updatedAt
			? formatLastModifiedDate(doc.updatedAt)
			: undefined,
		createdAt: doc.createdAt,
		assignedManager: doc.lastModifiedBy?.name,
		isFinal: !!(doc as DocumentResponse).currentVersionIsFinal,
		originalUrl: doc.originalUrl,
		currentWorker:
			doc.status === "IN_TRANSLATION"
				? (doc.lastModifiedBy?.name ?? doc.createdBy?.name)
				: (doc.createdBy?.name ?? lockStatus?.lockedBy?.name),
		currentVersionNumber: currentVersionNumber ?? undefined,
		userFacingVersionNumber: userFacingVersionNumber ?? undefined,
		isMyLock: true,
		sourceDocumentId: doc.sourceDocumentId ?? undefined,
		adminTranslationSessionActive: doc.adminTranslationSessionActive,
		adminSessionCopyDocumentId: doc.adminSessionCopyDocumentId,
		adminSessionUser: doc.adminSessionUser
			? {
					id: doc.adminSessionUser.id,
					name: doc.adminSessionUser.name,
					email: doc.adminSessionUser.email,
				}
			: undefined,
	};
	return item;
};

/** 번역 대기 목록과 동일한 복사본 행 변환(진행률·원문 버전 없이 목록용) */
function pendingStyleListItemFromResponse(
	doc: DocumentResponse,
	categoryMap: Map<number, string>,
): DocumentListItem {
	let progress = 0;
	if (doc.status === "APPROVED") {
		progress = 100;
	} else if (doc.status === "IN_TRANSLATION") {
		progress = 0;
	}
	const createdAt = new Date(doc.createdAt);
	const now = new Date();
	const diffDays = Math.ceil(
		(createdAt.getTime() + 7 * 24 * 60 * 60 * 1000 - now.getTime()) /
			(1000 * 60 * 60 * 24),
	);
	const deadline = diffDays > 0 ? `${diffDays}일 후` : "마감됨";
	const category = resolveCategoryDisplayName(doc.categoryId, categoryMap);
	return {
		id: doc.id,
		title: doc.title,
		category,
		categoryId: doc.categoryId,
		estimatedLength: doc.estimatedLength,
		progress,
		deadline,
		priority: Priority.MEDIUM,
		status: doc.status as DocumentState,
		lastModified: doc.updatedAt
			? formatLastModifiedDate(doc.updatedAt)
			: undefined,
		createdAt: doc.createdAt,
		assignedManager: doc.lastModifiedBy?.name,
		isFinal: !!doc.currentVersionIsFinal,
		originalUrl: doc.originalUrl,
	};
}

type WorkingRowItem = DocumentListItem & {
	isCopyRow?: boolean;
	isLoadingRow?: boolean;
	createdById?: number;
	hasHandoverRequest?: boolean;
	latestHandover?: DocumentResponse["latestHandover"];
	rowNumber?: number;
};

export default function TranslationsWorking() {
	const navigate = useNavigate();
	const { user } = useUser();
	const isAdmin =
		user?.role === UserRole.SUPER_ADMIN || user?.role === UserRole.ADMIN;
	const [sourceDocuments, setSourceDocuments] = useState<DocumentListItem[]>(
		[],
	);
	/** 내가 작업 중인 복사본 id (이어하기·액션용) */
	const [workingCopyIds, setWorkingCopyIds] = useState<Set<number>>(
		() => new Set(),
	);
	const [copiesBySourceId, setCopiesBySourceId] = useState<
		Map<number, WorkingRowItem[]>
	>(() => new Map());
	const [expandedSourceIds, setExpandedSourceIds] = useState<Set<number>>(
		() => new Set(),
	);
	const [loadingCopySourceIds, setLoadingCopySourceIds] = useState<Set<number>>(
		() => new Set(),
	);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [selectedCategoryMajor, setSelectedCategoryMajor] =
		useState<string>("전체");
	const [selectedCategoryMinor, setSelectedCategoryMinor] =
		useState<string>("전체");
	const [selectedSourceLabel, setSelectedSourceLabel] =
		useState<string>("전체");
	const [categoryMap, setCategoryMap] = useState<Map<number, string>>(
		new Map(),
	);
	const [sortOption, setSortOption] = useState<DocumentSortOption>({
		field: "createdAt",
		order: "desc",
	});
	const [selectedStatuses, setSelectedStatuses] = useState<DocumentState[]>([]);
	const [startTranslationLoading, setStartTranslationLoading] = useState(false);
	const [continueTranslationLoading, setContinueTranslationLoading] =
		useState(false);
	const [memoPreviewRow, setMemoPreviewRow] = useState<WorkingRowItem | null>(
		null,
	);

	const completedParagraphsByDocIdRef = useRef<Map<number, number[]>>(new Map());
	const copiesBySourceIdRef = useRef<Map<number, WorkingRowItem[]>>(new Map());

	// 예전에 초안 필터가 저장돼 있으면 제거
	useEffect(() => {
		setSelectedStatuses((prev) =>
			prev.filter((s) => s !== DocumentState.PENDING_TRANSLATION),
		);
	}, []);

	const mapCopiesResponseToListItems = useCallback(
		(docs: DocumentResponse[]): WorkingRowItem[] => {
			return docs.map((doc) => {
				const listItem = pendingStyleListItemFromResponse(doc, categoryMap);
				if (
					["PENDING_REVIEW", "APPROVED", "PUBLISHED"].includes(doc.status) &&
					doc.lastModifiedBy?.name
				) {
					listItem.currentWorker = doc.lastModifiedBy.name;
				} else if (doc.status === "IN_TRANSLATION" && doc.createdBy?.name) {
					listItem.currentWorker = doc.createdBy.name;
				}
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
				const row: WorkingRowItem = { ...listItem };
				if (doc.createdBy?.id != null) row.createdById = doc.createdBy.id;
				row.hasHandoverRequest = !!doc.latestHandover;
				row.latestHandover = doc.latestHandover;
				return row;
			});
		},
		[categoryMap],
	);

	// API: 내 작업 복사본 → 원문 id 수집 → 원문만 로드 (복사본은 펼칠 때 lazy)
	useEffect(() => {
		let cancelled = false;

		const fetchDocuments = async () => {
			if (!user?.id) {
				setLoading(false);
				setError("로그인이 필요합니다.");
				return;
			}
			try {
				setLoading(true);
				setError(null);

				const [categoryList, myWorkingDocs] = await Promise.all([
					categoryApi.getAllCategories(),
					documentApi.getMyWorkingAssignments(),
				]);
				if (cancelled) return;

				const map = buildCategoryMapFromList(categoryList);
				setCategoryMap(map);

				setWorkingCopyIds(new Set(myWorkingDocs.map((d) => d.id)));

				const completedMap = new Map<number, number[]>();
				for (const doc of myWorkingDocs) {
					if (doc.completedParagraphs?.length) {
						completedMap.set(doc.id, doc.completedParagraphs);
					}
				}
				completedParagraphsByDocIdRef.current = completedMap;

				const uniqueSourceIds = new Set<number>();
				for (const d of myWorkingDocs) {
					if (d.sourceDocumentId != null) {
						uniqueSourceIds.add(Number(d.sourceDocumentId));
					} else {
						uniqueSourceIds.add(Number(d.id));
					}
				}
				const ids = [...uniqueSourceIds];

				const sourceResponses = await documentApi.getDocumentsByIds(ids);
				if (cancelled) return;

				const sourceById = new Map(sourceResponses.map((d) => [d.id, d]));
				const sources = ids
					.map((id) => sourceById.get(id))
					.filter((doc): doc is DocumentResponse => doc != null)
					.map((doc) => {
						const item = convertToDocumentListItem(doc, map);
						if (
							["PENDING_REVIEW", "APPROVED", "PUBLISHED"].includes(doc.status) &&
							doc.lastModifiedBy?.name
						) {
							item.currentWorker = doc.lastModifiedBy.name;
						} else if (doc.status === "IN_TRANSLATION" && doc.createdBy?.name) {
							item.currentWorker = doc.createdBy.name;
						}
						if (doc.currentVersionId) item.currentVersionId = doc.currentVersionId;
						if (doc.currentVersionNumber != null)
							item.currentVersionNumber = doc.currentVersionNumber;
						if (doc.userFacingVersionNumber != null)
							item.userFacingVersionNumber = doc.userFacingVersionNumber;
						if (doc.currentVersionIsFinal != null) item.isFinal = doc.currentVersionIsFinal;
						if (doc.adminTranslationSessionActive != null)
							item.adminTranslationSessionActive = doc.adminTranslationSessionActive;
						if (doc.adminSessionCopyDocumentId != null)
							item.adminSessionCopyDocumentId = doc.adminSessionCopyDocumentId;
						if (doc.adminSessionUser) item.adminSessionUser = doc.adminSessionUser;
						return item;
					});

				setSourceDocuments(sources);
				setCopiesBySourceId(new Map());
				setExpandedSourceIds(new Set());
			} catch (err) {
				if (cancelled) return;
				console.error("❌ 문서 목록 조회 실패:", err);
				setError(
					err instanceof Error
						? err.message
						: "문서 목록을 불러오는데 실패했습니다.",
				);
				setSourceDocuments([]);
				setCopiesBySourceId(new Map());
				setWorkingCopyIds(new Set());
			} finally {
				if (!cancelled) setLoading(false);
			}
		};

		fetchDocuments();
		return () => {
			cancelled = true;
		};
	}, [user?.id]);

	// 카테고리 이름만 갱신 (원문·이미 로드된 복사본 행 포함)
	useEffect(() => {
		if (categoryMap.size === 0) return;
		const patchCategory = (doc: DocumentListItem): DocumentListItem => ({
			...doc,
			category: resolveCategoryDisplayName(doc.categoryId, categoryMap),
		});
		setSourceDocuments((prev) => prev.map(patchCategory));
		setCopiesBySourceId((prev) => {
			const next = new Map<number, WorkingRowItem[]>();
			for (const [id, rows] of prev) next.set(id, rows.map(patchCategory));
			return next;
		});
	}, [categoryMap]);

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
		for (const doc of sourceDocuments) {
			const label = getSourceLabel(doc.originalUrl);
			if (label) set.add(label);
		}
		const ordered = ["CREV", "ICR", "CREATION", "ANCIENTPATRIARCHS", "기타"];
		return ordered.filter((v) => set.has(v));
	}, [sourceDocuments]);

	const documentMatchesCategoryFilter = useCallback(
		(doc: DocumentListItem) => {
			let categoryMatch = true;
			if (selectedCategoryMajor !== "전체") {
				const p = splitCategoryName(doc.category);
				if (!p) categoryMatch = false;
				else if (p.major !== selectedCategoryMajor) categoryMatch = false;
				else if (selectedCategoryMinor !== "전체")
					categoryMatch = p.minor === selectedCategoryMinor;
			}
			if (!categoryMatch) return false;
			if (selectedSourceLabel === "전체") return true;
			const label = getSourceLabel(doc.originalUrl) ?? "기타";
			return label === selectedSourceLabel;
		},
		[selectedCategoryMajor, selectedCategoryMinor, selectedSourceLabel],
	);

	const documentIdsInCategory = useMemo(() => {
		const filtered = [...sourceDocuments].filter(documentMatchesCategoryFilter);
		return filtered.map((d) => d.id);
	}, [sourceDocuments, documentMatchesCategoryFilter]);

	useEffect(() => {
		copiesBySourceIdRef.current = copiesBySourceId;
	}, [copiesBySourceId]);

	const allSourceIds = useMemo(
		() => sourceDocuments.map((d) => d.id).filter((id) => !Number.isNaN(id)),
		[sourceDocuments],
	);

	const progressDocumentIds = useMemo(
		() =>
			sourceDocuments
				.filter((d) => d.status === DocumentState.IN_TRANSLATION)
				.map((d) => d.id),
		[sourceDocuments],
	);

	const {
		generatedCopyCountBySourceId,
		myInTranslationBySourceId,
		originalParagraphCountByDocumentId,
	} = useSourceCopyMetadata(allSourceIds, user?.id, progressDocumentIds);

	useEffect(() => {
		if (originalParagraphCountByDocumentId.size === 0) return;
		setSourceDocuments((prev) =>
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

	const categoryFilteredSortedSources = useMemo(() => {
		const filtered = [...sourceDocuments].filter(documentMatchesCategoryFilter);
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
		sourceDocuments,
		documentMatchesCategoryFilter,
		sortOption,
		generatedCopyCountBySourceId,
	]);

	const createdAtRankBySourceId = useMemo(() => {
		const filtered = [...sourceDocuments].filter(documentMatchesCategoryFilter);
		filtered.sort(compareByCreatedAtThenId);
		const rankMap = new Map<number, number>();
		filtered.forEach((d, i) => rankMap.set(d.id, i + 1));
		return rankMap;
	}, [sourceDocuments, documentMatchesCategoryFilter]);

	const isCopyFilterMode = selectedStatuses.length > 0;

	const sourcesVisibleForTable = useMemo(() => {
		const list = categoryFilteredSortedSources;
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
		categoryFilteredSortedSources,
		selectedStatuses,
		copiesBySourceId,
		isCopyFilterMode,
	]);

	const copyFilterPrefetchDone = useMemo(() => {
		if (!isCopyFilterMode) return true;
		if (categoryFilteredSortedSources.length === 0) return true;
		return categoryFilteredSortedSources.every((d) =>
			copiesBySourceId.has(d.id),
		);
	}, [isCopyFilterMode, categoryFilteredSortedSources, copiesBySourceId]);

	const copyFilterSourceIdsKey = useMemo(() => {
		if (!isCopyFilterMode) return "";
		return categoryFilteredSortedSources
			.map((d) => d.id)
			.sort((a, b) => a - b)
			.join(",");
	}, [isCopyFilterMode, categoryFilteredSortedSources]);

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

	const tableData: WorkingRowItem[] = useMemo(() => {
		const rows: WorkingRowItem[] = [];
		for (const item of sourcesVisibleForTable) {
			rows.push({ ...item, isCopyRow: false });
			const rowExpanded = isCopyFilterMode
				? true
				: expandedSourceIds.has(item.id);
			if (rowExpanded) {
				const copies = copiesBySourceId.get(item.id);
				const isLoading = loadingCopySourceIds.has(item.id);
				if (isLoading && copies === undefined) {
					rows.push({
						id: -item.id,
						title: "이 문서를 수정 중인 문서 불러오는 중…",
						isCopyRow: true,
						sourceDocumentId: item.id,
						isLoadingRow: true,
						rowNumber: 1,
					} as WorkingRowItem);
				} else if (Array.isArray(copies)) {
					if (copies.length === 0) {
						rows.push({
							id: -item.id,
							title: "이 원문을 수정 중인 문서가 없습니다.",
							isCopyRow: true,
							sourceDocumentId: item.id,
							isLoadingRow: true,
							rowNumber: 1,
						} as WorkingRowItem);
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
							} as WorkingRowItem);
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

	const toggleStatusFilter = useCallback((st: DocumentState) => {
		setSelectedStatuses((prev) =>
			prev.includes(st) ? prev.filter((x) => x !== st) : [...prev, st],
		);
	}, []);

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

	const handleResumeMyTranslationFromSource = async (doc: DocumentListItem) => {
		if (startTranslationLoading) return;
		setStartTranslationLoading(true);
		try {
			const myCopy = await documentApi.getMyCopyBySourceId(doc.id);
			if (myCopy) {
				navigate(`/translations/${myCopy.id}/work`, {
					state: { from: "/translations/working" },
				});
				return;
			}
			alert("편집 중인 내 글을 찾을 수 없습니다.");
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

		let replaceExisting = false;
		try {
			const myCopy = await documentApi.getMyCopyBySourceId(doc.id);
			if (myCopy && myCopy.status === "IN_TRANSLATION") {
				const replace = window.confirm(
					"이미 내가 편집 중인 글이 있습니다.\n편집하던 내 글을 지우고 처음부터 새로 시작할까요?\n(취소하면 기존 글을 그대로 유지합니다.)",
				);
				if (!replace) return;
				replaceExisting = true;
			}
		} catch (err) {
			console.warn("내 복사본 조회 실패:", err);
		}

		setStartTranslationLoading(true);
		try {
			const res = await translationWorkApi.startTranslation(doc.id, {
				replaceExisting,
			});
			navigate(`/translations/${res.id}/work`, {
				state: { from: "/translations/working" },
			});
		} catch (err: unknown) {
			const anyErr = err as {
				response?: { data?: { message?: string } };
				message?: string;
			};
			const msg =
				anyErr?.response?.data?.message ||
				anyErr?.message ||
				"편집을 시작하지 못했습니다. 잠시 후 다시 시도해 주세요.";
			alert(msg);
		} finally {
			setStartTranslationLoading(false);
		}
	};

	const handleHandoverContinue = async (doc: WorkingRowItem) => {
		if (continueTranslationLoading) return;
		const sourceId = doc.sourceDocumentId ?? doc.id;
		let replaceExisting = false;
		try {
			const myCopy = await documentApi.getMyCopyBySourceId(sourceId);
			if (myCopy && myCopy.status === "IN_TRANSLATION") {
				const replace = window.confirm(
					"같은 글은 한 번에 하나씩만 편집할 수 있어요.\n편집하던 내 글을 지우고 이 편집본을 이어받을까요?",
				);
				if (!replace) return;
				replaceExisting = true;
			}
		} catch (err) {
			console.warn("내 복사본 조회 실패:", err);
		}

		setContinueTranslationLoading(true);
		try {
			const newDoc = await documentApi.copyForContinuation(doc.id, {
				replaceExisting,
			});
			navigate(`/translations/${newDoc.id}/work`, {
				state: { from: "/translations/working" },
			});
		} catch (err: unknown) {
			const anyErr = err as {
				response?: { data?: { message?: string } };
				message?: string;
			};
			const msg =
				anyErr?.response?.data?.message ||
				anyErr?.message ||
				"이어받기에 실패했습니다.";
			alert(msg);
		} finally {
			setContinueTranslationLoading(false);
		}
	};

	const handleAbandonMyCopy = async (row: WorkingRowItem) => {
		const confirmed = window.confirm(
			`"${row.title}" 편집을 중단할까요?\n지금까지 편집하고 저장해 둔 내 내용이 모두 지워지며, 이후 처음부터 새로 편집하거나 다른 분의 글을 이어받을 수 있습니다.`,
		);
		if (!confirmed) return;
		try {
			await documentApi.deleteDocument(row.id);
			const sourceId = row.sourceDocumentId;
			if (sourceId != null) {
				setCopiesBySourceId((prev) => {
					const next = new Map(prev);
					const list = next.get(sourceId);
					if (list) {
						next.set(
							sourceId,
							list.filter((c) => c.id !== row.id),
						);
					}
					return next;
				});
			}
			setWorkingCopyIds((prev) => {
				const next = new Set(prev);
				next.delete(row.id);
				return next;
			});
			if (sourceId != null) {
				const remaining = (copiesBySourceId.get(sourceId) ?? []).filter(
					(c) =>
						c.id !== row.id &&
						(workingCopyIds.has(Number(c.id)) ||
							Number(c.createdById) === Number(user?.id)),
				);
				if (remaining.length === 0) {
					setSourceDocuments((prev) => prev.filter((d) => d.id !== sourceId));
				}
			}
		} catch (err: unknown) {
			const anyErr = err as {
				response?: { data?: { message?: string } };
				message?: string;
			};
			alert(
				anyErr?.response?.data?.message ||
					anyErr?.message ||
					"작업 중단에 실패했습니다. 잠시 후 다시 시도해 주세요.",
			);
		}
	};

	const handleViewDetail = (doc: DocumentListItem) => {
		navigate(`/documents/${doc.id}?from=working`);
	};

	const renderAdminSessionBadge = (row: WorkingRowItem) => {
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

	const expandColumn: TableColumn<WorkingRowItem> = {
		key: "expand",
		label: "",
		width: "minmax(28px, 36px)",
		render: (item) => {
			if (item.isCopyRow || (item as WorkingRowItem).isLoadingRow) {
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

	const nColumn: TableColumn<WorkingRowItem> = {
		key: "createdAtOrder",
		label: "N",
		sortKey: "createdAt",
		width: "minmax(2.25rem, max-content)",
		align: "center",
		render: (item) => {
			const row = item as WorkingRowItem;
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

	const numberColumn: TableColumn<WorkingRowItem> = {
		key: "rowNumber",
		label: "편집 수",
		sortKey: "generatedCopyCount",
		width: "minmax(2.5rem, max-content)",
		align: "center",
		render: (item) => {
			const row = item as WorkingRowItem;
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
					title="해당 원문에서 생성된 복사본 문서 수"
				>
					{generated}
				</span>
			);
		},
	};

	const columns: TableColumn<WorkingRowItem>[] = [
		nColumn,
		numberColumn,
		expandColumn,
		{
			key: "title",
			label: "문서 제목",
			sortKey: "title",
			width: "minmax(120px, 1fr)",
			render: (item) => {
				const row = item as WorkingRowItem;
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
					{item.isCopyRow && !(item as WorkingRowItem).isLoadingRow && (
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
				const row = item as WorkingRowItem;
				if (row.isLoadingRow)
					return (
						<span style={{ color: colors.secondaryText, fontSize: "12px" }}>
							-
						</span>
					);
				const wrapStatus = (inner: ReactNode) => (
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
					const showMyTranslationBadge =
						myInTranslationBySourceId.get(item.id) === true;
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
									setMemoPreviewRow(row);
								}}
								title={
									row.latestHandover?.memo
										? `메모 확인: ${row.latestHandover.memo}`
										: "메모 확인"
								}
								style={{
									display: "inline-flex",
									alignItems: "center",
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
			width: "minmax(4.25rem, max-content)",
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
						(item as WorkingRowItem).isLoadingRow
							? undefined
							: (item.category ?? "-")
					}
				>
					{(item as WorkingRowItem).isLoadingRow ? "-" : (item.category ?? "-")}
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
					{(item as WorkingRowItem).isLoadingRow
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
					{(item as WorkingRowItem).isLoadingRow
						? "-"
						: item.lastModified || "-"}
				</span>
			),
		},
		{
			key: "currentWorker",
			label: "작업자",
			width: "minmax(3.75rem, max-content)",
			render: (item) => {
				if (!item.isCopyRow || (item as WorkingRowItem).isLoadingRow)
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
				if ((item as WorkingRowItem).isLoadingRow)
					return (
						<span style={{ color: colors.secondaryText, fontSize: "12px" }}>
							-
						</span>
					);
				if (!item.isCopyRow) {
					return (
						<span
							style={{ color: colors.primaryText, fontSize: "12px" }}
							title="초벌 기준 v1부터 시작합니다. 누군가 번역 작업을 하면 v2부터 쌓입니다."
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
				if ((item as WorkingRowItem).isLoadingRow)
					return (
						<span style={{ color: colors.secondaryText, fontSize: "12px" }}>
							-
						</span>
					);
				const row = item as WorkingRowItem;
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
				const adminEditLocked =
					hasInAppSession &&
					!isSessionOwner &&
					(isSourceRow ||
						(item.isCopyRow && Number(row.id) === Number(activeCopyId)));
				const hasMyActiveCopyOnSource =
					isSourceRow && myInTranslationBySourceId.get(item.id) === true;
				const showStartBtn =
					isSourceRow && !hasMyActiveCopyOnSource && !adminEditLocked;
				const showSourceResumeMyBtn =
					isSourceRow && hasMyActiveCopyOnSource && !adminEditLocked;
				const isMyCopy =
					item.isCopyRow &&
					(workingCopyIds.has(Number(row.id)) ||
						Number(row.createdById) === Number(user?.id));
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
										state: { from: "/translations/working" },
									});
								}}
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
									handleAbandonMyCopy(row);
								}}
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
									const ok = window.confirm(
										`[이어받기 안내]\n\n• 다른 분(${row.currentWorker || "편집자"})이 편집해 둔 내용은 그대로 남습니다.\n• 그 내용을 그대로 가져와 내 이름으로 이어서 편집합니다.\n\n이어받아서 편집할까요?`,
									);
									if (!ok) return;
									handleHandoverContinue(row);
								}}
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
									const ok = window.confirm(
										`[관리자 직접 편집 안내]\n\n• 새 편집본을 따로 만들지 않고 ${row.currentWorker ? `${row.currentWorker}님이 편집 중인 글` : "선택한 편집본"}을 바로 수정합니다.\n• 수정하는 동안에는 내용이 겹치지 않도록 다른 분의 저장과 제출이 잠시 막힙니다.\n• 원래 편집 내용을 건드리지 않고 내 버전으로 작업하려면 '이어받기'를 눌러주세요.\n\n바로 수정하러 이동할까요?`,
									);
									if (!ok) return;
									navigate(`/translations/${item.id}/work`, {
										state: { from: "/translations/working" },
									});
								}}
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
				padding: "2% 1.6%",
				backgroundColor: colors.primaryBackground,
				minHeight: "100vh",
				width: "100%",
				maxWidth: "100%",
				minWidth: 0,
				marginLeft: "auto",
				marginRight: "auto",
				boxSizing: "border-box",
			}}
		>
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
					내가 작업 중인 문서
				</h1>
				<div
					style={{
						fontSize: "clamp(0.8rem, 0.95vw, 0.875rem)",
						color: colors.secondaryText,
						marginBottom: "1.25%",
						padding: "1% 1.25%",
						backgroundColor: "#F8F9FA",
						borderRadius: "4px",
					}}
				>
					번역 중은 내가 만들었거나 수정한 복사본, 검토 대기·승인·게시는 내가
					시작한 문서가 여기에 표시됩니다. 관리자가 같은 복사본에서 작업 중이면
					상태 옆에 표시됩니다. 카테고리·상태 필터와 열 헤더 정렬은 번역 대기
					문서와 동일합니다.
				</div>

				{/* 필터: 번역 대기 문서와 동일 (대분류·소분류 + 상태) */}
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
									{WORKING_PAGE_STATUS_FILTER_ORDER.map((st) => {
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

				{/* 테이블 — 열 헤더 정렬 번역 대기 문서와 동일 */}
				{loading ||
				(isCopyFilterMode &&
					!copyFilterPrefetchDone &&
					categoryFilteredSortedSources.length > 0) ? (
					<div
						style={{
							padding: "4% 2%",
							textAlign: "center",
							color: colors.primaryText,
							fontSize: "clamp(0.8rem, 0.95vw, 0.875rem)",
						}}
					>
						{loading ? "로딩 중..." : "복사본 목록을 불러오는 중…"}
					</div>
				) : (
					<Table
						fitWidth
						columnGap="0.35rem"
						columns={columns}
						data={tableData}
						onRowClick={(item) => {
							const row = item as WorkingRowItem;
							if (row.isLoadingRow) return;
							if (row.isCopyRow) {
								handleViewDetail(item);
							} else if (!isCopyFilterMode) {
								toggleSourceExpand(item.id);
							}
						}}
						getRowStyle={(item) => {
							const row = item as WorkingRowItem;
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
							const row = item as WorkingRowItem;
							if (row.isCopyRow || row.isLoadingRow)
								return { backgroundColor: "#C8C8C8" };
							return undefined;
						}}
						emptyMessage="표시할 문서가 없습니다. 카테고리·상태 필터를 확인해 주세요."
						sortField={sortOption.field}
						sortOrder={sortOption.order}
						onColumnSort={handleColumnSort}
						plainRowStyle
					/>
				)}
			</div>

			{/* 메모 확인 모달 */}
			{memoPreviewRow && memoPreviewRow.latestHandover && (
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
					onClick={() => setMemoPreviewRow(null)}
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
							{memoPreviewRow.latestHandover.handedOverBy && (
								<div style={{ color: colors.secondaryText }}>
									작성자:{" "}
									<strong style={{ color: "#111827" }}>
										{memoPreviewRow.latestHandover.handedOverBy.name}
									</strong>
									{memoPreviewRow.latestHandover.handedOverAt && (
										<span>
											{" "}
											·{" "}
											{new Date(
												memoPreviewRow.latestHandover.handedOverAt,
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
									{memoPreviewRow.latestHandover.memo}
								</div>
							</div>
							{memoPreviewRow.latestHandover.terms && (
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
										{memoPreviewRow.latestHandover.terms}
									</div>
								</div>
							)}
						</div>
						<div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
							<Button
								variant="secondary"
								onClick={() => setMemoPreviewRow(null)}
								style={{ fontSize: "12px" }}
							>
								닫기
							</Button>
							{Number(memoPreviewRow.createdById) !== Number(user?.id) && (
								<Button
									variant="primary"
									onClick={() => {
										const target = memoPreviewRow;
										setMemoPreviewRow(null);
										handleHandoverContinue(target);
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
		</div>
	);
}
