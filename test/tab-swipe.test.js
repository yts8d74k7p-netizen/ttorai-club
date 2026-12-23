'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const swipe = require('../public/tab-swipe.js');

const INDEX_HTML = path.join(__dirname, '..', 'public', 'index.html');

function node(opts) {
  const attrs = opts.attrs || {};
  const classes = opts.classes || [];
  return {
    nodeType: 1,
    tagName: opts.tagName || 'DIV',
    parentElement: opts.parent || null,
    scrollWidth: opts.scrollWidth == null ? 100 : opts.scrollWidth,
    clientWidth: opts.clientWidth == null ? 100 : opts.clientWidth,
    overflowX: opts.overflowX || 'visible',
    isContentEditable: Boolean(opts.contentEditable),
    classList: {
      contains(name) {
        return classes.includes(name);
      }
    },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
    }
  };
}

describe('decideSwipeDirection', () => {
  test('left swipe past the distance threshold goes to the next tab', () => {
    assert.equal(swipe.decideSwipeDirection(-80, 10), 'next');
  });

  test('right swipe past the distance threshold goes to the previous tab', () => {
    assert.equal(swipe.decideSwipeDirection(80, -8), 'prev');
  });

  test('short movement is ignored', () => {
    assert.equal(swipe.decideSwipeDirection(-40, 2), null);
    assert.equal(swipe.decideSwipeDirection(55, 0), null);
  });

  test('mostly vertical movement is ignored even if far enough', () => {
    assert.equal(swipe.decideSwipeDirection(-70, 60), null);
    assert.equal(swipe.decideSwipeDirection(90, 80), null);
  });

  test('horizontal dominance requires the configured ratio', () => {
    assert.equal(swipe.decideSwipeDirection(-90, 50), 'next');
    assert.equal(swipe.decideSwipeDirection(-90, 70), null);
  });

  test('custom thresholds are honored', () => {
    assert.equal(swipe.decideSwipeDirection(-40, 0, { minDistance: 30, dominance: 2 }), 'next');
    assert.equal(swipe.decideSwipeDirection(-40, 25, { minDistance: 30, dominance: 2 }), null);
  });

  test('non-numeric deltas are ignored', () => {
    assert.equal(swipe.decideSwipeDirection('left', 0), null);
    assert.equal(swipe.decideSwipeDirection(NaN, 0), null);
  });
});

describe('adjacentTabId', () => {
  const tabs = swipe.TAB_IDS;

  test('moves one tab at a time in order', () => {
    assert.equal(swipe.adjacentTabId(tabs, 'dash', 'next'), 'members');
    assert.equal(swipe.adjacentTabId(tabs, 'members', 'next'), 'friends');
    assert.equal(swipe.adjacentTabId(tabs, 'game', 'prev'), 'tx');
  });

  test('stops at the first and last tab without wrapping', () => {
    assert.equal(swipe.adjacentTabId(tabs, 'dash', 'prev'), null);
    assert.equal(swipe.adjacentTabId(tabs, 'game', 'next'), null);
  });

  test('unknown tab or direction returns null', () => {
    assert.equal(swipe.adjacentTabId(tabs, 'missing', 'next'), null);
    assert.equal(swipe.adjacentTabId(tabs, 'dash', 'sideways'), null);
  });
});

describe('swipeStartBlocked', () => {
  test('blocks when a modal is open or more than one finger is down', () => {
    const page = node({});
    assert.equal(swipe.swipeStartBlocked(page, { modalOpen: true }), true);
    assert.equal(swipe.swipeStartBlocked(page, { touchCount: 2 }), true);
    assert.equal(swipe.swipeStartBlocked(page, { modalOpen: false, touchCount: 1 }), false);
  });

  test('blocks gestures that start in form controls, canvas, or marked ignore areas', () => {
    assert.equal(swipe.swipeStartBlocked(node({ tagName: 'INPUT' })), true);
    assert.equal(swipe.swipeStartBlocked(node({ tagName: 'TEXTAREA' })), true);
    assert.equal(swipe.swipeStartBlocked(node({ tagName: 'SELECT' })), true);
    assert.equal(swipe.swipeStartBlocked(node({ tagName: 'CANVAS' })), true);
    assert.equal(swipe.swipeStartBlocked(node({ attrs: { 'data-swipe-ignore': '' } })), true);
    assert.equal(swipe.swipeStartBlocked(node({ classes: ['modal'] })), true);
  });

  test('blocks gestures that start inside horizontally scrollable content', () => {
    const table = node({
      overflowX: 'auto',
      scrollWidth: 860,
      clientWidth: 360,
      attrs: { id: 'membersTableWrap' }
    });
    const cell = node({ tagName: 'TD', parent: table });
    assert.equal(swipe.isHorizontallyScrollable(table), true);
    assert.equal(swipe.swipeStartBlocked(cell), true);
  });

  test('does not treat a non-overflowing overflow-x container as a swipe block', () => {
    const wrap = node({ overflowX: 'auto', scrollWidth: 360, clientWidth: 360 });
    const cell = node({ parent: wrap });
    assert.equal(swipe.isHorizontallyScrollable(wrap), false);
    assert.equal(swipe.swipeStartBlocked(cell), false);
  });

  test('walks ancestors so a child of an ignore region is blocked', () => {
    const gameArea = node({ attrs: { 'data-swipe-ignore': '', id: 'reactionArea' } });
    const label = node({ tagName: 'SPAN', parent: gameArea });
    assert.equal(swipe.swipeStartBlocked(label), true);
  });
});

describe('tab swipe markup', () => {
  test('index.html loads the helper, labels tabs, and keeps tap handlers', () => {
    const html = fs.readFileSync(INDEX_HTML, 'utf8');
    assert.match(html, /<script src="tab-swipe\.js"><\/script>/);
    assert.match(html, /id="tabBar"/);
    for (const id of swipe.TAB_IDS) {
      assert.match(html, new RegExp('data-tab="' + id + '"'));
      assert.match(html, new RegExp("onclick=\"showTab\\('" + id + "'\\)\""));
    }
    assert.match(html, /id="membersTableWrap"[^>]*data-swipe-ignore/);
    assert.match(html, /id="yearChart"/);
    assert.match(html, /id="reactionArea"[^>]*data-swipe-ignore/);
    assert.match(html, /id="colorArea"[^>]*data-swipe-ignore/);
    assert.match(html, /id="timingTrack"[^>]*data-swipe-ignore/);
  });
});
