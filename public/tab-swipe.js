(function (root) {
  'use strict';

  const TAB_IDS = ['dash', 'members', 'friends', 'rules', 'tx', 'game'];
  const DEFAULT_MIN_DISTANCE = 56;
  const DEFAULT_DOMINANCE = 1.5;

  function decideSwipeDirection(dx, dy, options) {
    const minDistance = options && options.minDistance != null ? Number(options.minDistance) : DEFAULT_MIN_DISTANCE;
    const dominance = options && options.dominance != null ? Number(options.dominance) : DEFAULT_DOMINANCE;
    const x = Number(dx);
    const y = Number(dy);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    const absX = Math.abs(x);
    const absY = Math.abs(y);
    if (absX < minDistance) return null;
    if (absX < absY * dominance) return null;
    if (x < 0) return 'next';
    if (x > 0) return 'prev';
    return null;
  }

  function adjacentTabId(tabIds, currentId, direction) {
    const ids = Array.isArray(tabIds) && tabIds.length ? tabIds : TAB_IDS;
    const index = ids.indexOf(currentId);
    if (index < 0) return null;
    if (direction === 'next') return index < ids.length - 1 ? ids[index + 1] : null;
    if (direction === 'prev') return index > 0 ? ids[index - 1] : null;
    return null;
  }

  function overflowXOf(el) {
    if (!el) return '';
    if (typeof el.overflowX === 'string') return el.overflowX;
    if (typeof getComputedStyle === 'function' && el.nodeType === 1) {
      try {
        return getComputedStyle(el).overflowX || '';
      } catch (e) {
        return '';
      }
    }
    return '';
  }

  function isFormControl(el) {
    if (!el) return false;
    const tag = el.tagName ? String(el.tagName).toUpperCase() : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'OPTION') return true;
    return Boolean(el.isContentEditable);
  }

  function isHorizontallyScrollable(el) {
    if (!el || el.nodeType !== 1) return false;
    const scrollWidth = Number(el.scrollWidth) || 0;
    const clientWidth = Number(el.clientWidth) || 0;
    if (scrollWidth <= clientWidth + 1) return false;
    const overflowX = overflowXOf(el);
    return overflowX === 'auto' || overflowX === 'scroll' || overflowX === 'overlay';
  }

  function elementBlocksSwipe(el) {
    if (!el || el.nodeType !== 1) return false;
    if (typeof el.getAttribute === 'function' && el.getAttribute('data-swipe-ignore') != null) return true;
    if (isFormControl(el)) return true;
    const tag = el.tagName ? String(el.tagName).toUpperCase() : '';
    if (tag === 'CANVAS') return true;
    if (el.classList && typeof el.classList.contains === 'function' && el.classList.contains('modal')) return true;
    if (isHorizontallyScrollable(el)) return true;
    return false;
  }

  function swipeStartBlocked(startEl, options) {
    if (options && options.modalOpen) return true;
    if (options && Number(options.touchCount) > 1) return true;
    let el = startEl;
    while (el) {
      if (elementBlocksSwipe(el)) return true;
      el = el.parentElement || (el.parentNode && el.parentNode.nodeType === 1 ? el.parentNode : null);
    }
    return false;
  }

  function anyModalOpen(doc) {
    if (!doc || typeof doc.querySelectorAll !== 'function') return false;
    const modals = doc.querySelectorAll('.modal');
    for (let i = 0; i < modals.length; i++) {
      const modal = modals[i];
      const inline = modal.style && modal.style.display;
      if (inline === 'block') return true;
      if (!inline && typeof getComputedStyle === 'function') {
        try {
          if (getComputedStyle(modal).display === 'block') return true;
        } catch (e) {
          // Ignore style lookup failures in non-browser test doubles.
        }
      }
    }
    return false;
  }

  const api = {
    TAB_IDS,
    DEFAULT_MIN_DISTANCE,
    DEFAULT_DOMINANCE,
    decideSwipeDirection,
    adjacentTabId,
    isFormControl,
    isHorizontallyScrollable,
    elementBlocksSwipe,
    swipeStartBlocked,
    anyModalOpen
  };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.TtoraiTabSwipe = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
