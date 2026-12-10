/**
 * DB 저장·게시용 HTML 추출 유틸
 * - head/meta/link/script 제거
 * - crev.info 등 기사 본문(#contentPost article) 우선 추출
 */

const CONTENT_ROOT_SELECTORS = [
  '#contentPost article',
  '#content article',
  'article',
  'main',
  '[role="main"]',
];

const REMOVED_SELECTOR =
  'script, style, meta, link, noscript, title, head, base, span.mce_SELRES_start, [data-mce-type="bookmark"], iframe[data-disabled="true"]';

function hasMeaningfulContent(root: Element): boolean {
  const text = root.textContent?.trim() ?? '';
  return text.length > 20 || root.querySelectorAll('img').length > 0;
}

function selectContentRoot(doc: Document): Element {
  for (const selector of CONTENT_ROOT_SELECTORS) {
    const candidate = doc.querySelector(selector);
    if (candidate && hasMeaningfulContent(candidate)) {
      return candidate;
    }
  }
  return doc.body;
}

function sanitizeContentRoot(root: Element): void {
  root.querySelectorAll(REMOVED_SELECTOR).forEach((el) => el.remove());

  root.querySelectorAll('iframe').forEach((iframe) => {
    const src = iframe.getAttribute('src')?.trim() ?? '';
    const text = iframe.textContent?.trim() ?? '';
    if (!src && !text) {
      iframe.remove();
    }
  });

  root.querySelectorAll('*').forEach((el) => {
    el.removeAttribute('contenteditable');
    el.removeAttribute('data-paragraph-id');
    el.removeAttribute('data-paragraph-index');
    el.removeAttribute('data-transflow-id');
    el.removeAttribute('data-component-editable');
    el.classList.remove('component-selected');
    if (el.getAttribute('class')?.trim() === '') {
      el.removeAttribute('class');
    }

    const htmlEl = el as HTMLElement;
    if (htmlEl.style) {
      const outline = (htmlEl.style.outline || '').toLowerCase();
      if (
        outline.includes('dashed') ||
        outline.includes('3px solid') ||
        outline.includes('#c0c0c0') ||
        outline.includes('rgb(192, 192, 192)') ||
        outline.includes('#000000') ||
        outline.includes('rgb(0, 0, 0)') ||
        outline === 'none'
      ) {
        htmlEl.style.removeProperty('outline');
        htmlEl.style.removeProperty('outline-offset');
      }
      if (
        htmlEl.style.cursor === 'pointer' ||
        htmlEl.style.cursor === 'text' ||
        htmlEl.style.cursor === 'default'
      ) {
        htmlEl.style.removeProperty('cursor');
      }
      if (htmlEl.style.boxShadow === 'none') {
        htmlEl.style.removeProperty('box-shadow');
      }
      if (htmlEl.getAttribute('style')?.trim() === '') {
        htmlEl.removeAttribute('style');
      }
    }
  });
}

/**
 * iframe/document에서 DB 저장용 본문 HTML 추출 (body/article innerHTML)
 */
export function extractPersistableHtml(doc: Document): string {
  const root = selectContentRoot(doc);
  const clone = root.cloneNode(true) as Element;
  sanitizeContentRoot(clone);
  return clone.innerHTML.trim();
}

/**
 * HTML 문자열에서 DB 저장용 본문 추출
 */
export function extractPersistableHtmlFromString(html: string): string {
  if (!html?.trim()) {
    return html;
  }
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  return extractPersistableHtml(doc);
}

/**
 * iframe document에서 DB 저장용 HTML 추출
 */
export function extractPersistableHtmlFromIframeDoc(
  iframeDoc: Document,
): string {
  return extractPersistableHtml(iframeDoc);
}

/**
 * fragment HTML을 iframe srcDoc/write용 최소 문서로 감싸기
 */
export function wrapHtmlForEditor(html: string): string {
  const trimmed = html?.trim() ?? '';
  if (!trimmed) {
    return '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body></body></html>';
  }
  if (/^<!DOCTYPE/i.test(trimmed) || /^<html[\s>]/i.test(trimmed)) {
    return html;
  }
  return `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>${html}</body></html>`;
}

/**
 * HTML 문자열에서 모든 하이퍼링크(<a>)를 해제하고 내부 텍스트·서식만 유지
 */
export function stripHyperlinksFromHtml(html: string): string {
  if (!html?.trim()) {
    return html;
  }
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    const links = Array.from(doc.querySelectorAll('a'));
    if (links.length === 0) {
      return html;
    }
    links.forEach((a) => {
      const parent = a.parentNode;
      if (!parent) return;
      while (a.firstChild) {
        parent.insertBefore(a.firstChild, a);
      }
      parent.removeChild(a);
    });
    if (/^<!DOCTYPE/i.test(html.trim()) || /^<html[\s>]/i.test(html.trim())) {
      return `<!DOCTYPE html>${doc.documentElement.outerHTML}`;
    }
    return doc.body.innerHTML;
  } catch {
    return html;
  }
}

/**
 * 살아있는 iframe Document 내부의 모든 하이퍼링크(<a>)를 해제 (텍스트·서식은 유지)
 */
export function stripHyperlinksInDocument(doc: Document): void {
  if (!doc?.body) return;
  const links = Array.from(doc.querySelectorAll('a'));
  links.forEach((a) => {
    const parent = a.parentNode;
    if (!parent) return;
    while (a.firstChild) {
      parent.insertBefore(a.firstChild, a);
    }
    parent.removeChild(a);
  });
}

/**
 * 에디터 iframe 내 선택 영역의 모든 서식(볼드, 글자 크기, 색상, 제목 태그 등)을 기본 본문으로 초기화
 */
export function clearSelectionFormattingInIframe(iframeDoc: Document): void {
  if (!iframeDoc) return;
  const selection = iframeDoc.getSelection();
  if (!selection || selection.rangeCount === 0) return;

  // 1. 브라우저 기본 인라인 서식 제거
  iframeDoc.execCommand('removeFormat', false);

  // 2. H1~H6 제목 태그 안에 있으면 일반 문단(<p>)으로 복원
  const range = selection.getRangeAt(0);
  const anchorEl =
    range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
      ? (range.commonAncestorContainer as HTMLElement)
      : range.commonAncestorContainer.parentElement;
  const headingEl = anchorEl?.closest('h1, h2, h3, h4, h5, h6');
  if (headingEl) {
    iframeDoc.execCommand('formatBlock', false, '<p>');
  }

  // 3. 선택 영역 및 감싸는 요소의 인라인 서식·강제 볼드·잔상 border 초기화
  const resetStyleProps = (el: HTMLElement) => {
    if (!el.style) return;
    el.style.removeProperty('font-weight');
    el.style.removeProperty('font-size');
    el.style.removeProperty('font-style');
    el.style.removeProperty('text-decoration');
    el.style.removeProperty('color');
    el.style.removeProperty('background-color');
    el.style.removeProperty('line-height');
    if (el.style.borderStyle === 'solid' && !el.style.borderWidth) {
      el.style.borderWidth = '0';
    }
  };

  const updatedRange = selection.rangeCount > 0 ? selection.getRangeAt(0) : range;
  const containerEl =
    updatedRange.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
      ? (updatedRange.commonAncestorContainer as HTMLElement)
      : updatedRange.commonAncestorContainer.parentElement;

  if (containerEl) {
    const blockEl = containerEl.closest(
      'p, div, li, blockquote, span',
    ) as HTMLElement | null;
    if (blockEl && blockEl !== iframeDoc.body) {
      resetStyleProps(blockEl);
      const computed = iframeDoc.defaultView?.getComputedStyle(blockEl);
      if (computed) {
        const weightNum = Number(computed.fontWeight);
        if (
          computed.fontWeight === 'bold' ||
          (!Number.isNaN(weightNum) && weightNum >= 600)
        ) {
          blockEl.style.fontWeight = 'normal';
        }
      }
    }

    containerEl.querySelectorAll('*').forEach((node) => {
      const htmlEl = node as HTMLElement;
      if (!updatedRange.collapsed && !selection.containsNode(htmlEl, true)) {
        return;
      }
      resetStyleProps(htmlEl);
      const tag = htmlEl.tagName.toLowerCase();
      if (
        ['b', 'strong', 'i', 'em', 'u', 's', 'strike', 'font', 'mark'].includes(
          tag,
        )
      ) {
        const parent = htmlEl.parentNode;
        if (parent) {
          while (htmlEl.firstChild) {
            parent.insertBefore(htmlEl.firstChild, htmlEl);
          }
          parent.removeChild(htmlEl);
        }
      }
    });
  }
}

/**
 * 에디터 표시용: fragment 저장본은 wrap, full document는 그대로 유지
 */
export function prepareHtmlForEditorDisplay(html: string): string {
  const trimmed = html?.trim() ?? '';
  if (!trimmed) {
    return wrapHtmlForEditor('');
  }
  if (/^<!DOCTYPE/i.test(trimmed) || /^<html[\s>]/i.test(trimmed)) {
    return html;
  }
  return wrapHtmlForEditor(trimmed);
}
