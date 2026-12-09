/**
 * Knowledge-graph exploration: filter by node and relation type, focus on one
 * node's neighborhood, plus connectivity stats. Pure logic (no React or
 * vis-network) for node:test coverage, keeping the page component presentational.
 */
import type { ConceptEdge, ConceptNode, GraphNodeType } from '../types/models.ts';
import { translateKey } from '../i18n/dictionaries.ts';
import type { LanguageCode } from '../i18n/languages.ts';

export interface GraphFilterOptions {
  /** Visible node types. */
  activeTypes: ReadonlySet<GraphNodeType>;
  /**
   * Visible relation types. `null` means "all"; an EMPTY set shows no edges
   * (the user hid them all).
   */
  activeRelations: ReadonlySet<string> | null;
  /** Neighborhood-focus root node; `null` disables focus. */
  focusNodeId: string | null;
  /** Max neighborhood depth (>= 1). Ignored without `focusNodeId`. */
  focusDepth: number;
}

/** One node's type, with the graph's historic default. */
export function nodeTypeOf(node: ConceptNode): GraphNodeType {
  return node.node_type || 'resource';
}

/**
 * Ids reachable from `rootId` within `depth` hops. `depth = 0` returns only
 * the root. When the root is absent from the graph the set is empty (nodes are
 * never invented).
 */
export function collectNeighborhood(
  edges: readonly ConceptEdge[],
  rootId: string,
  depth: number,
  nodeIds?: ReadonlySet<string>
): Set<string> {
  const reached = new Set<string>();
  if (!rootId) return reached;
  if (nodeIds && !nodeIds.has(rootId)) return reached;

  const maxDepth = Math.max(0, Math.floor(depth));
  reached.add(rootId);
  let frontier = new Set<string>([rootId]);

  for (let hop = 0; hop < maxDepth && frontier.size > 0; hop += 1) {
    const next = new Set<string>();
    for (const edge of edges) {
      let neighbor: string | null = null;
      if (frontier.has(edge.source_id)) neighbor = edge.target_id;
      else if (frontier.has(edge.target_id)) neighbor = edge.source_id;
      if (!neighbor) continue;
      if (nodeIds && !nodeIds.has(neighbor)) continue;
      if (reached.has(neighbor)) continue;
      reached.add(neighbor);
      next.add(neighbor);
    }
    frontier = next;
  }

  return reached;
}

/** Relation types actually present on edges, sorted. */
export function availableRelationTypes(edges: readonly ConceptEdge[]): string[] {
  const set = new Set<string>();
  for (const edge of edges) {
    if (edge.connection_type) set.add(edge.connection_type);
  }
  return Array.from(set).sort();
}

/**
 * Applies in order: node-type filter, relation-type filter, neighborhood
 * focus. The result only keeps edges with both ends visible.
 */
export function applyGraphFilters(
  nodes: readonly ConceptNode[],
  edges: readonly ConceptEdge[],
  options: GraphFilterOptions
): { nodes: ConceptNode[]; edges: ConceptEdge[] } {
  const typeFiltered = nodes.filter((node) => options.activeTypes.has(nodeTypeOf(node)));
  const visibleIds = new Set(typeFiltered.map((node) => node.id));

  const relationsActive = options.activeRelations !== null;
  const relationFiltered = edges.filter(
    (edge) =>
      visibleIds.has(edge.source_id) &&
      visibleIds.has(edge.target_id) &&
      (!relationsActive || options.activeRelations!.has(edge.connection_type))
  );

  if (!options.focusNodeId || options.focusDepth <= 0) {
    return { nodes: typeFiltered, edges: relationFiltered };
  }

  const neighborhood = collectNeighborhood(
    relationFiltered,
    options.focusNodeId,
    options.focusDepth,
    visibleIds
  );
  const focusedNodes = typeFiltered.filter((node) => neighborhood.has(node.id));
  const focusedEdges = relationFiltered.filter(
    (edge) => neighborhood.has(edge.source_id) && neighborhood.has(edge.target_id)
  );

  return { nodes: focusedNodes, edges: focusedEdges };
}

/** Per-node degree (incident edge count), counting each end once. */
export function computeDegrees(
  nodes: readonly ConceptNode[],
  edges: readonly ConceptEdge[]
): Map<string, number> {
  const degree = new Map<string, number>();
  for (const node of nodes) degree.set(node.id, 0);
  for (const edge of edges) {
    if (degree.has(edge.source_id)) degree.set(edge.source_id, degree.get(edge.source_id)! + 1);
    if (degree.has(edge.target_id)) degree.set(edge.target_id, degree.get(edge.target_id)! + 1);
  }
  return degree;
}

export interface ConnectivityStats {
  total: number;
  connected: number;
  isolated: number;
  /** Ids of connectionless nodes (organize candidates). */
  isolatedIds: string[];
}

/** How many nodes have at least one edge vs. stand isolated. */
export function computeConnectivityStats(
  nodes: readonly ConceptNode[],
  edges: readonly ConceptEdge[]
): ConnectivityStats {
  const degree = computeDegrees(nodes, edges);

  const isolatedIds: string[] = [];
  for (const [id, count] of degree.entries()) {
    if (count === 0) isolatedIds.push(id);
  }

  return {
    total: nodes.length,
    connected: nodes.length - isolatedIds.length,
    isolated: isolatedIds.length,
    isolatedIds
  };
}

/**
 * Tells apart two things the UI must NEVER conflate:
 *
 *  - `isolatedGlobally`: nodes with no relation in the full graph.
 *  - `apparentlyIsolated`: nodes that look relationless ONLY in the current
 *    view because a filter or neighborhood focus hides their edges.
 *
 * Without this split, type filtering made linked nodes look disconnected and
 * connectivity stats lied. Global connectivity stays honest: measured on the
 * full graph, not the view.
 */
export interface IsolationExplanation {
  isolatedGlobally: number;
  apparentlyIsolated: number;
  apparentlyIsolatedIds: string[];
}

export function explainIsolation(
  allNodes: readonly ConceptNode[],
  allEdges: readonly ConceptEdge[],
  visibleNodes: readonly ConceptNode[],
  visibleEdges: readonly ConceptEdge[]
): IsolationExplanation {
  const globalDegree = computeDegrees(allNodes, allEdges);
  const viewDegree = computeDegrees(visibleNodes, visibleEdges);

  let isolatedGlobally = 0;
  for (const node of allNodes) {
    if ((globalDegree.get(node.id) ?? 0) === 0) isolatedGlobally += 1;
  }

  const apparentlyIsolatedIds: string[] = [];
  for (const node of visibleNodes) {
    if ((viewDegree.get(node.id) ?? 0) === 0 && (globalDegree.get(node.id) ?? 0) > 0) {
      apparentlyIsolatedIds.push(node.id);
    }
  }

  return {
    isolatedGlobally,
    apparentlyIsolated: apparentlyIsolatedIds.length,
    apparentlyIsolatedIds
  };
}

/** Ranking entry by connection count. */
export interface GraphDegreeEntry {
  id: string;
  name: string;
  type: GraphNodeType;
  degree: number;
}

export interface GraphComponentStats {
  /** Count of mutually disconnected groups (an isolated node is its own group). */
  count: number;
  largestSize: number;
  /** Sizes largest-first, for sizing without guessing. */
  sizes: number[];
}

export interface GraphRecentEntry {
  id: string;
  name: string;
  type: GraphNodeType;
  /** Known creation or update date (YYYY-MM-DD or ISO). */
  date: string;
}

export interface GraphAnalytics {
  totalNodes: number;
  totalEdges: number;
  connectedNodes: number;
  isolatedNodes: number;
  isolatedIds: string[];
  /** Per-type node counts (present types only). */
  typeCounts: Partial<Record<GraphNodeType, number>>;
  /** Highest-DEGREE nodes (literal label; never "most important"). */
  topConnected: GraphDegreeEntry[];
  /** Threshold for "unusually high degree". */
  highDegreeThreshold: number;
  /** Nodes above the statistical degree threshold. */
  highDegree: GraphDegreeEntry[];
  /** Resources, courses, and books with 0-1 connections: weakly linked material. */
  weakResources: GraphDegreeEntry[];
  components: GraphComponentStats;
  /** Dated items, newest first. */
  recent: GraphRecentEntry[];
  /** False when no node exposes dates: no recent activity is invented. */
  hasDateInfo: boolean;
}

const DEGREE_ENTRY_LIMIT = 5;
const WEAK_RESOURCE_LIMIT = 8;
const RECENT_LIMIT = 6;
const RESOURCE_TYPES: ReadonlySet<GraphNodeType> = new Set<GraphNodeType>(['resource', 'course', 'book']);

function degreeEntry(node: ConceptNode, degree: number): GraphDegreeEntry {
  return { id: node.id, name: node.name, type: nodeTypeOf(node), degree };
}

/** Connected-group sizes (undirected union) over the given nodes. */
export function computeComponentSizes(
  nodes: readonly ConceptNode[],
  edges: readonly ConceptEdge[]
): number[] {
  const adjacency = new Map<string, string[]>();
  for (const node of nodes) adjacency.set(node.id, []);
  for (const edge of edges) {
    if (!adjacency.has(edge.source_id) || !adjacency.has(edge.target_id)) continue;
    adjacency.get(edge.source_id)!.push(edge.target_id);
    adjacency.get(edge.target_id)!.push(edge.source_id);
  }

  const visited = new Set<string>();
  const sizes: number[] = [];
  for (const node of nodes) {
    if (visited.has(node.id)) continue;
    let size = 0;
    const stack = [node.id];
    visited.add(node.id);
    while (stack.length > 0) {
      const current = stack.pop()!;
      size += 1;
      for (const neighbor of adjacency.get(current) ?? []) {
        if (!visited.has(neighbor)) {
          visited.add(neighbor);
          stack.push(neighbor);
        }
      }
    }
    sizes.push(size);
  }
  return sizes.sort((a, b) => b - a);
}

/**
 * STRUCTURAL graph analytics: real topological properties (degree,
 * connectivity, components, dates). Never infers domain, intelligence, or
 * importance: `topConnected` literally means "highest connection counts".
 */
export function computeGraphAnalytics(
  nodes: readonly ConceptNode[],
  edges: readonly ConceptEdge[]
): GraphAnalytics {
  const degree = computeDegrees(nodes, edges);

  let connectedNodes = 0;
  const isolatedIds: string[] = [];
  const typeCounts: Partial<Record<GraphNodeType, number>> = {};

  for (const node of nodes) {
    const type = nodeTypeOf(node);
    typeCounts[type] = (typeCounts[type] ?? 0) + 1;
    const value = degree.get(node.id) ?? 0;
    if (value > 0) connectedNodes += 1;
    else isolatedIds.push(node.id);
  }
  isolatedIds.sort();

  const entries = nodes
    .map(node => degreeEntry(node, degree.get(node.id) ?? 0))
    .sort((a, b) => b.degree - a.degree || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

  const topConnected = entries.filter(entry => entry.degree > 0).slice(0, DEGREE_ENTRY_LIMIT);

  // Unusual-degree threshold: mean + 2 stddevs, floored at 4 so tiny graphs
  // are never labeled "unusual".
  const degrees = nodes.map(node => degree.get(node.id) ?? 0);
  const mean = degrees.length > 0 ? degrees.reduce((sum, value) => sum + value, 0) / degrees.length : 0;
  const variance = degrees.length > 0
    ? degrees.reduce((sum, value) => sum + (value - mean) ** 2, 0) / degrees.length
    : 0;
  const highDegreeThreshold = Math.max(4, Math.ceil(mean + 2 * Math.sqrt(variance)));
  const highDegree = entries.filter(entry => entry.degree >= highDegreeThreshold);

  const weakResources = entries
    .filter(entry => RESOURCE_TYPES.has(entry.type) && entry.degree <= 1)
    .sort((a, b) => a.degree - b.degree || a.name.localeCompare(b.name))
    .slice(0, WEAK_RESOURCE_LIMIT);

  const sizes = computeComponentSizes(nodes, edges);

  const recent: GraphRecentEntry[] = [];
  let hasDateInfo = false;
  for (const node of nodes) {
    const raw = node.meta?.updated_at || node.meta?.created_at;
    if (!raw) continue;
    const date = String(raw).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    hasDateInfo = true;
    recent.push({ id: node.id, name: node.name, type: nodeTypeOf(node), date });
  }
  recent.sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

  return {
    totalNodes: nodes.length,
    totalEdges: edges.length,
    connectedNodes,
    isolatedNodes: isolatedIds.length,
    isolatedIds,
    typeCounts,
    topConnected,
    highDegreeThreshold,
    highDegree,
    weakResources,
    components: {
      count: sizes.length,
      largestSize: sizes.length > 0 ? sizes[0] : 0,
      sizes
    },
    recent: recent.slice(0, RECENT_LIMIT),
    hasDateInfo
  };
}

/**
 * Large-graph rendering (audit point 12, graph block 2).
 *
 * The page used to hand the whole filtered graph to vis-network: a full
 * `DataSet` rebuild on every change, physics stabilized over a fixed 150
 * iterations whatever the size, and no cap on rendered nodes. The three
 * helpers below keep the fix bounded and pure (no React, no vis-network),
 * so they are covered by node:test and the component stays presentational.
 */

/**
 * Default cap on rendered nodes. Above this the canvas, the physics
 * stabilization and the per-node DOM bookkeeping make interaction sluggish
 * on ordinary hardware, while the analytics panel still reports the FULL
 * graph (the cap only limits what is drawn). The number is a rendering
 * budget, not a data limit: nothing is deleted, and filtering or focusing
 * on a node brings the hidden part back into view.
 */
export const DEFAULT_GRAPH_RENDER_LIMIT = 300;

/** Result of capping a graph for rendering. */
export interface CappedGraph {
  nodes: ConceptNode[];
  edges: ConceptEdge[];
  /** Nodes in the input graph (before the cap). */
  totalNodes: number;
  /** Nodes actually handed to the renderer. */
  renderedNodes: number;
  /** True when the cap dropped at least one node. */
  capped: boolean;
  /** Nodes hidden by the cap (`totalNodes - renderedNodes`). */
  hiddenNodeCount: number;
}

/**
 * Caps a graph for rendering, keeping the best-connected nodes first.
 *
 * Selection is by degree (descending, ties broken by id so the choice is
 * deterministic), because a high-degree node anchors the visible structure
 * while an arbitrary first-N slice could hide the whole connected core.
 * The KEPT nodes are returned in their original input order, and every edge
 * touching a hidden node is dropped with it (vis-network cannot draw an
 * edge to a node that is not in the DataSet).
 */
export function capGraphForRendering(
  nodes: readonly ConceptNode[],
  edges: readonly ConceptEdge[],
  limit: number = DEFAULT_GRAPH_RENDER_LIMIT
): CappedGraph {
  const totalNodes = nodes.length;
  const safeLimit = Math.max(0, Math.floor(limit));
  if (totalNodes <= safeLimit) {
    return {
      nodes: [...nodes],
      edges: [...edges],
      totalNodes,
      renderedNodes: totalNodes,
      capped: false,
      hiddenNodeCount: 0
    };
  }
  const degree = computeDegrees(nodes, edges);
  const ranked = [...nodes].sort(
    (a, b) => (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0) || a.id.localeCompare(b.id)
  );
  const kept = new Set(ranked.slice(0, safeLimit).map((node) => node.id));
  return {
    nodes: nodes.filter((node) => kept.has(node.id)),
    edges: edges.filter((edge) => kept.has(edge.source_id) && kept.has(edge.target_id)),
    totalNodes,
    renderedNodes: kept.size,
    capped: true,
    hiddenNodeCount: totalNodes - kept.size
  };
}

/**
 * Adaptive physics stabilization iterations for a graph of `nodeCount`
 * nodes. The old value was a fixed 150 for every size; a 5-node graph does
 * not need 150 iterations to settle, and the cost is proportional to the
 * node count. Small graphs settle in 50, medium ones in 100, and only
 * large graphs keep the historic 150 (never more: the render cap bounds
 * the input, so iterations stay bounded too).
 */
export function physicsIterationsFor(nodeCount: number): number {
  if (nodeCount <= 25) return 50;
  if (nodeCount <= 100) return 100;
  return 150;
}

/** Minimal diff between two snapshots of DataSet items, by id. */
export interface DataSetDiff<T> {
  /** Items whose id is new: `DataSet.add`. */
  added: T[];
  /** Items whose id existed but whose content changed: `DataSet.update`. */
  updated: T[];
  /** Ids that disappeared: `DataSet.remove`. */
  removedIds: Array<string | number>;
}

/**
 * Diffs two snapshots of `{ id, ... }` items so the page can update the
 * vis-network DataSet incrementally (`add` / `update` / `remove`) instead
 * of `clear()` + `add(all)`. The rebuild discarded every node position on
 * each change and forced a full re-stabilization; an incremental update
 * keeps positions of surviving nodes and only lays out what is new.
 *
 * Content comparison is by `JSON.stringify`: the caller builds both
 * snapshots with the same mapper (same key order), so equal content means
 * equal text. Ids are compared as strings, so `'1'` and `1` are the same
 * node.
 */
export function diffDataSetItems<T extends { id: string | number }>(
  prev: readonly T[],
  next: readonly T[]
): DataSetDiff<T> {
  const prevById = new Map<string, { item: T; json: string }>();
  for (const item of prev) {
    prevById.set(String(item.id), { item, json: JSON.stringify(item) });
  }
  const nextById = new Map<string, { item: T; json: string }>();
  for (const item of next) {
    nextById.set(String(item.id), { item, json: JSON.stringify(item) });
  }

  const added: T[] = [];
  const updated: T[] = [];
  for (const [key, entry] of nextById) {
    const old = prevById.get(key);
    if (!old) added.push(entry.item);
    else if (old.json !== entry.json) updated.push(entry.item);
  }
  const removedIds: Array<string | number> = [];
  for (const [key, entry] of prevById) {
    if (!nextById.has(key)) removedIds.push(entry.item.id);
  }
  return { added, updated, removedIds };
}

export function buildGraphInsights(analytics: GraphAnalytics, lang: LanguageCode = 'es'): string[] {
  if (analytics.totalNodes === 0) {
    return [translateKey(lang, 'graph.insight.empty')];
  }

  const insights: string[] = [];

  if (analytics.isolatedNodes > 0) {
    insights.push(
      analytics.isolatedNodes === 1
        ? translateKey(lang, 'graph.insight.isolatedOne')
        : translateKey(lang, 'graph.insight.isolatedOther', { n: analytics.isolatedNodes })
    );
  }

  if (analytics.components.count > 1) {
    insights.push(
      translateKey(lang, 'graph.insight.groups', { n: analytics.components.count, m: analytics.components.largestSize })
    );
  }

  if (analytics.weakResources.length > 0) {
    insights.push(
      translateKey(lang, `graph.insight.${analytics.weakResources.length === 1 ? 'weakOne' : 'weakOther'}`, { n: analytics.weakResources.length })
    );
  }

  const most = analytics.topConnected[0];
  if (most) {
    insights.push(translateKey(lang, 'graph.insight.topMost', { name: most.name, n: most.degree }));
  }

  if (analytics.highDegree.length > 0) {
    insights.push(
      translateKey(lang, `graph.insight.${analytics.highDegree.length === 1 ? 'hubOne' : 'hubOther'}`, { n: analytics.highDegree.length, t: analytics.highDegreeThreshold })
    );
  }

  if (analytics.recent.length > 0) {
    insights.push(translateKey(lang, 'graph.insight.recentAct', { n: analytics.recent.length, date: analytics.recent[0].date }));
  }

  return insights;
}
