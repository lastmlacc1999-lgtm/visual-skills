/**
 * registry.js — one lookup table for every node type.
 * Craft nodes first in the library because they are the reason this canvas
 * exists; model nodes are the execution layer underneath them.
 */

import { CRAFT_NODES } from './craft.js';
import { A2E_NODES, CATALOG } from './a2e.js';

export const ALL_NODES = [...CRAFT_NODES, ...A2E_NODES];

const BY_TYPE = new Map(ALL_NODES.map((n) => [n.type, n]));

export const nodeDef = (type) => BY_TYPE.get(type);

export const GROUPS = [
  { id: 'craft', label: 'Craft · the dramaturgy layer' },
  { id: 'still', label: 'Stills' },
  { id: 'motion', label: 'Video' },
  { id: 'audio', label: 'Voice & music' },
  { id: 'face', label: 'Avatars & faces' },
  { id: 'util', label: 'Utility' },
];

export function library() {
  return GROUPS.map((g) => ({
    ...g,
    items: ALL_NODES.filter((n) => n.cat === g.id),
  })).filter((g) => g.items.length);
}

export function searchNodes(q) {
  const needle = q.trim().toLowerCase();
  if (!needle) return ALL_NODES;
  return ALL_NODES.filter((n) =>
    [n.title, n.short, n.about, n.badge, n.type].join(' ').toLowerCase().includes(needle)
  );
}

export { CATALOG };
