import type { BoardTicket } from '@switchboard/shared/routes/extensionRoutes';
import { itemHref } from './board.js';

const ITEM = 'switchboard-menu-item';
const SVG_NS = 'http://www.w3.org/2000/svg';
// Codicon (CC BY 4.0).
const VSCODE =
  'M15.434 1.72887L12.14 0.144875C12.002 0.078875 11.855 0.046875 11.709 0.046875C11.353 0.046875 11.18 0.211875 11.155 0.228875C11.073 0.270875 11.005 0.337875 11.004 0.338875L4.698 6.08888L1.951 4.00488C1.832 3.91388 1.69 3.86987 1.548 3.86987C1.387 3.86987 1.226 3.92788 1.1 4.04288L0.219 4.84387C0.074 4.97587 0.001 5.15688 0.001 5.33687C0.001 5.51687 0.073 5.69688 0.218 5.82888L2.6 8.00088L0.217 10.1719C0.072 10.3039 0 10.4839 0 10.6639C0 10.8439 0.073 11.0249 0.218 11.1569L1.099 11.9579C1.226 12.0729 1.386 12.1309 1.547 12.1309C1.688 12.1309 1.83 12.0859 1.95 11.9959L4.697 9.91187L11.003 15.6619C11.003 15.6619 11.072 15.7299 11.155 15.7719C11.179 15.7889 11.353 15.9529 11.709 15.9529C11.855 15.9529 12.003 15.9209 12.141 15.8549L15.435 14.2709C15.781 14.1049 16.001 13.7539 16.001 13.3699V2.62888C16.001 2.24487 15.781 1.89488 15.435 1.72787L15.434 1.72887ZM7.217 7.99988L12.002 4.36987V11.6299L7.217 7.99988Z';

/**
 * The board card whose More actions button, or the table row whose Row actions button, opened `list`: the button and the menu
 * share the tooltip id in `aria-labelledby`.
 */
export function menuCard(doc: Document, list: Element): Element | null {
  const label = list.getAttribute('aria-labelledby');

  for (const button of doc.querySelectorAll('[data-board-card-id] button[aria-haspopup="true"], #project-items-region [role="row"] button[aria-haspopup="true"]')) {
    if (label !== null && button.getAttribute('aria-labelledby') === label) {
      return button.closest('[data-board-card-id], [role="row"]')!;
    }
  }

  return null;
}

/** A 16px icon of one SVG path in GitHub's octicon styling. */
function icon(doc: Document, path: string): SVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  const shape = doc.createElementNS(SVG_NS, 'path');

  for (const [name, value] of Object.entries({ width: '16', height: '16', viewBox: '0 0 16 16', fill: 'currentColor', 'aria-hidden': 'true', class: 'octicon' })) {
    svg.setAttribute(name, value);
  }

  shape.setAttribute('d', path);
  svg.append(shape);
  return svg;
}

/** A Switchboard item made from a copy of one of GitHub's plain items, so it keeps GitHub's current styling. */
function menuItem(template: Element, label: string, iconPath: string, run: () => void): Element {
  const item = template.cloneNode(true) as Element;

  for (const attribute of ['id', 'aria-labelledby', 'aria-keyshortcuts', 'aria-disabled', 'data-is-disabled', 'data-variant']) {
    item.removeAttribute(attribute);
  }

  for (const element of item.querySelectorAll('[id]')) {
    element.removeAttribute('id');
  }

  item.querySelector('[data-component="ActionList.TrailingVisual"]')?.remove();
  item.classList.add(ITEM);
  item.setAttribute('tabindex', '-1');
  item.setAttribute('aria-label', label);
  item.querySelector('[data-component="ActionList.Item.Label"]')!.textContent = label;
  item.querySelector('[data-component="ActionList.LeadingVisual"]')?.replaceChildren(icon(item.ownerDocument, iconPath));

  item.addEventListener('click', (event) => {
    event.stopPropagation();
    run();
  });
  item.addEventListener('keydown', (event) => {
    if ((event as KeyboardEvent).key === 'Enter' || (event as KeyboardEvent).key === ' ') {
      event.preventDefault();
      event.stopPropagation();
      run();
    }
  });

  return item;
}

/**
 * Keeps Open in Switchboard (PRD R69) after a divider at the bottom of a card's More actions menu or a table row's Row actions menu, for a
 * card whose issue the server lists. A menu that already has it, or rightly has none, is left alone, so a pass that changes nothing makes no
 * mutation. A menu without a plain GitHub item to copy gets none.
 */
export function addMenuItems(doc: Document, list: Element, card: (url: string) => BoardTicket | undefined, open: (ticketUrl: string) => void): void {
  const owner = menuCard(doc, list);
  const template = list.querySelector(`:scope > li[role="menuitem"]:not([aria-haspopup]):not([data-variant]):not(.${ITEM})`);
  const url = owner === null ? undefined : itemHref(owner);
  const target = template !== null && url !== undefined && card(url) !== undefined ? { template, url } : null;

  if (list.hasAttribute('data-switchboard-items') === (target !== null)) {
    return;
  }

  if (target === null) {
    list.removeAttribute('data-switchboard-items');

    for (const element of list.querySelectorAll(`:scope > .${ITEM}, :scope > .${ITEM}-divider`)) {
      element.remove();
    }

    return;
  }

  list.setAttribute('data-switchboard-items', '');

  const divider = list.querySelector(':scope > li[data-component="ActionList.Divider"]')?.cloneNode(true) as Element | undefined;
  // The card is read again at the click, as GitHub can reuse the menu for another card. GitHub's menu closes on Escape and returns focus to its button.
  const run = (): void => {
    const current = menuCard(doc, list);
    const ticketUrl = (current === null ? undefined : itemHref(current)) ?? target.url;

    list.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    open(ticketUrl);
  };

  divider?.classList.add(`${ITEM}-divider`);
  list.append(...(divider === undefined ? [] : [divider]), menuItem(target.template, 'Open in Switchboard', VSCODE, run));
}

/** Adds Open in Switchboard to each card's or table row's actions menu GitHub has open in its portal; the page's pass runs it before GitHub's menu paints. */
export function updateCardMenus(doc: Document, card: (url: string) => BoardTicket | undefined, open: (ticketUrl: string) => void): void {
  for (const list of doc.querySelectorAll('ul[role="menu"][aria-labelledby]')) {
    addMenuItems(doc, list, card, open);
  }
}
