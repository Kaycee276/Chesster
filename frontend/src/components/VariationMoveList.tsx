import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ChevronDown,
  ChevronRight,
  GitBranch,
  MessageSquarePlus,
  MoreHorizontal,
  MoveUp,
  Trash2,
  X,
} from "lucide-react";
import {
  findNode,
  getSiblingInfo,
  isMainlineNode,
  type MoveNode,
  type VariationTree,
} from "../utils/variationTree";

interface VariationMoveListProps {
  tree: VariationTree;
  activeNodeId: string;
  onSelectNode: (nodeId: string) => void;
  onPromote: (nodeId: string) => void;
  onDelete: (nodeId: string) => void;
  onComment: (nodeId: string, comment: string) => void;
  renderQuality?: (nodeId: string) => ReactNode;
}

interface MenuState {
  nodeId: string;
  x: number;
  y: number;
}

function movePrefix(node: MoveNode): string {
  const moveNumber = Math.ceil(node.ply / 2);
  return node.ply % 2 === 1 ? `${moveNumber}.` : `${moveNumber}...`;
}

export default function VariationMoveList({
  tree,
  activeNodeId,
  onSelectNode,
  onPromote,
  onDelete,
  onComment,
  renderQuality,
}: VariationMoveListProps) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [commentNodeId, setCommentNodeId] = useState<string | null>(null);
  const [commentDraft, setCommentDraft] = useState("");
  const menuRef = useRef<HTMLDivElement>(null);

  const menuNode = useMemo(() => (menu ? findNode(tree, menu.nodeId) : null), [menu, tree]);

  useEffect(() => {
    if (!menu) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenu(null);
    };
    const onPointerDown = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenu(null);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [menu]);

  const toggleCollapsed = (nodeId: string) => {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  };

  const openMenu = (nodeId: string, x: number, y: number) => {
    const menuWidth = 190;
    const menuHeight = 132;
    const maxX = typeof window === "undefined" ? x : Math.max(8, window.innerWidth - menuWidth - 8);
    const maxY = typeof window === "undefined" ? y : Math.max(8, window.innerHeight - menuHeight - 8);
    setMenu({ nodeId, x: Math.min(x, maxX), y: Math.min(y, maxY) });
  };

  const startComment = (node: MoveNode) => {
    setCommentNodeId(node.id);
    setCommentDraft(node.comment ?? "");
    setMenu(null);
  };

  const renderNode = (node: MoveNode) => {
    const isActive = node.id === activeNodeId;
    const isMainline = isMainlineNode(tree, node.id);
    const isEditingComment = commentNodeId === node.id;
    const quality = renderQuality?.(node.id);

    return (
      <div
        key={node.id}
        data-testid={`move-node-${node.id}`}
        data-mainline={isMainline ? "true" : "false"}
        className={`rounded-md border transition-colors ${
          isActive
            ? "border-(--accent-primary)/70 bg-(--accent-dark)/35"
            : "border-transparent hover:bg-(--bg)/60"
        }`}
        onContextMenu={(event) => {
          event.preventDefault();
          openMenu(node.id, event.clientX, event.clientY);
        }}
      >
        <div className="flex min-w-0 items-center gap-1 px-1.5 py-1">
          <button
            type="button"
            onClick={() => onSelectNode(node.id)}
            aria-current={isActive ? "true" : undefined}
            aria-label={`View move ${movePrefix(node)} ${node.san}`}
            className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-xs font-mono"
          >
            <span className="shrink-0 text-[10px] text-(--text-tertiary)">{movePrefix(node)}</span>
            <span className={`truncate ${isActive ? "font-bold text-(--text)" : "text-(--text-secondary)"}`}>
              {node.san}
            </span>
          </button>
          {quality}
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              const rect = event.currentTarget.getBoundingClientRect();
              openMenu(node.id, rect.left, rect.bottom + 4);
            }}
            aria-label={`Move actions for ${node.san}`}
            className="rounded p-0.5 text-(--text-tertiary) hover:bg-(--bg-tertiary) hover:text-(--text)"
          >
            <MoreHorizontal size={13} aria-hidden="true" />
          </button>
        </div>

        {node.comment && !isEditingComment && (
          <p className="px-2 pb-1.5 text-[10px] italic text-(--text-tertiary)">{node.comment}</p>
        )}

        {isEditingComment && (
          <form
            className="flex items-center gap-1 border-t border-(--border)/60 px-1.5 py-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              onComment(node.id, commentDraft);
              setCommentNodeId(null);
              setCommentDraft("");
            }}
          >
            <input
              autoFocus
              value={commentDraft}
              onChange={(event) => setCommentDraft(event.target.value)}
              aria-label={`Comment for move ${node.san}`}
              placeholder="Add a comment"
              className="min-w-0 flex-1 rounded border border-(--border) bg-(--bg) px-2 py-1 text-[10px] outline-none focus:border-(--accent-primary)/60"
            />
            <button
              type="submit"
              className="rounded bg-(--accent-dark) px-2 py-1 text-[10px] font-semibold text-white hover:bg-(--accent-primary)"
            >
              Save
            </button>
            <button
              type="button"
              onClick={() => {
                setCommentNodeId(null);
                setCommentDraft("");
              }}
              aria-label="Cancel comment"
              className="rounded p-1 text-(--text-tertiary) hover:text-(--text)"
            >
              <X size={11} />
            </button>
          </form>
        )}

      </div>
    );
  };

  const renderVariation = (variation: MoveNode, depth: number): ReactNode => {
    const isCollapsed = collapsed.has(variation.id);
    return (
      <div
        key={`variation-${variation.id}`}
        className="my-1 rounded-r-lg border-l-2 border-(--accent-primary)/35 bg-(--bg)/35 py-1 pl-2 pr-1"
        style={{ marginLeft: `${Math.min(depth, 6) * 8}px` }}
      >
        <button
          type="button"
          onClick={() => toggleCollapsed(variation.id)}
          aria-expanded={!isCollapsed}
          aria-label={`${isCollapsed ? "Expand" : "Collapse"} variation starting ${variation.san}`}
          className="mb-0.5 flex items-center gap-1 text-[9px] font-semibold uppercase tracking-wide text-(--accent-primary)"
        >
          {isCollapsed ? <ChevronRight size={10} /> : <ChevronDown size={10} />}
          <GitBranch size={9} aria-hidden="true" />
          Variation
        </button>
        {!isCollapsed && (
          <div>
            {renderNode(variation)}
            {renderMainline(variation, depth + 1)}
          </div>
        )}
      </div>
    );
  };

  const renderMainline = (parent: MoveNode, depth: number): ReactNode[] => {
    const [mainline, ...variations] = parent.children;
    if (!mainline) return [];
    return [
      renderNode(mainline),
      ...variations.map((variation) => renderVariation(variation, depth + 1)),
      ...renderMainline(mainline, depth),
    ];
  };

  return (
    <div className="flex h-full min-h-0 flex-col" aria-label="Variation explorer">
      <div className="flex-1 min-h-0 overflow-y-auto p-1" role="list" aria-label="Move variations">
        {renderMainline(tree, 0)}
      </div>

      {menu && menuNode && (
        <div
          ref={menuRef}
          role="menu"
          aria-label={`Actions for move ${menuNode.san}`}
          className="fixed z-50 w-44 rounded-xl border border-(--border) bg-(--bg-secondary) p-1 shadow-xl"
          style={{ left: menu.x, top: menu.y }}
        >
          <button
            type="button"
            role="menuitem"
            disabled={getSiblingInfo(tree, menuNode.id).index <= 0}
            onClick={() => {
              onPromote(menuNode.id);
              setMenu(null);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-(--text) hover:bg-(--bg-tertiary) disabled:cursor-not-allowed disabled:opacity-40"
          >
            <MoveUp size={12} aria-hidden="true" /> Promote to Mainline
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={getSiblingInfo(tree, menuNode.id).index <= 0}
            onClick={() => {
              onDelete(menuNode.id);
              setMenu(null);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-red-300 hover:bg-red-500/10 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Trash2 size={12} aria-hidden="true" /> Delete Variation
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => startComment(menuNode)}
            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-(--text) hover:bg-(--bg-tertiary)"
          >
            <MessageSquarePlus size={12} aria-hidden="true" /> Add Comment
          </button>
        </div>
      )}
    </div>
  );
}
