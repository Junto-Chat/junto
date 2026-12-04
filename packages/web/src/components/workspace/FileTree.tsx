import type { TreeEntry } from '@junto/shared';
import { useEffect, useState, type MouseEvent } from 'react';
import { useWorkspace } from '../../stores/workspace';
import { ChevronRight, File as FileIcon, Folder, Link2 } from 'lucide-react';

type Menu = { x: number; y: number; path: string; type: TreeEntry['type'] | 'root' } | null;

const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);
const parentOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

export function FileTree({ tableId }: { tableId: string }) {
  const [menu, setMenu] = useState<Menu>(null);
  const ws = useWorkspace();
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener('click', close);
    window.addEventListener('keydown', close);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', close);
    };
  }, [menu]);

  const askCreate = (dir: string, kind: 'create' | 'mkdir') => {
    const name = prompt(kind === 'create' ? 'New file name' : 'New folder name');
    if (name?.trim()) void ws.createEntry(tableId, kind, join(dir, name.trim()));
  };
  const askRename = (path: string) => {
    const next = prompt('Rename to', path);
    if (next?.trim() && next.trim() !== path) void ws.renameEntry(tableId, path, next.trim());
  };
  const askDelete = (path: string, isDir: boolean) => {
    if (confirm(`Delete ${isDir ? 'folder ' : ''}${path}${isDir ? ' and everything in it' : ''}?`))
      void ws.deleteEntry(tableId, path);
  };

  const openMenu = (e: MouseEvent, path: string, type: TreeEntry['type'] | 'root') => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, path, type });
  };

  return (
    <div
      className="relative h-full overflow-auto px-1 py-1.5 text-sm"
      onContextMenu={(e) => openMenu(e, '', 'root')}
      role="tree"
      aria-label="Files"
    >
      <Dir tableId={tableId} path="" depth={0} onMenu={openMenu} />
      {menu && (
        <ul
          className="fixed z-50 min-w-40 rounded-lg border border-border bg-popover p-1 text-sm text-popover-foreground shadow-lg"
          style={{ left: menu.x, top: menu.y }}
          role="menu"
        >
          {(menu.type === 'dir' || menu.type === 'root') && (
            <>
              <MenuItem label="New file" onClick={() => askCreate(menu.path, 'create')} />
              <MenuItem label="New folder" onClick={() => askCreate(menu.path, 'mkdir')} />
            </>
          )}
          {menu.type === 'file' && (
            <MenuItem
              label="New file here"
              onClick={() => askCreate(parentOf(menu.path), 'create')}
            />
          )}
          {menu.type !== 'root' && (
            <>
              <MenuItem label="Rename" onClick={() => askRename(menu.path)} />
              <MenuItem
                label="Delete"
                danger
                onClick={() => askDelete(menu.path, menu.type === 'dir')}
              />
            </>
          )}
        </ul>
      )}
    </div>
  );
}

function MenuItem({
  label,
  onClick,
  danger,
}: {
  label: string;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <li role="menuitem">
      <button
        onClick={onClick}
        className={`w-full rounded-md px-2.5 py-1.5 text-left hover:bg-accent ${danger ? 'text-destructive' : ''}`}
      >
        {label}
      </button>
    </li>
  );
}

function Dir({
  tableId,
  path,
  depth,
  onMenu,
}: {
  tableId: string;
  path: string;
  depth: number;
  onMenu: (e: MouseEvent, path: string, type: TreeEntry['type']) => void;
}) {
  const entries = useWorkspace((s) => s.tables[tableId]?.trees[path]);
  const expanded = useWorkspace((s) => s.tables[tableId]?.expanded);
  const active = useWorkspace((s) => s.tables[tableId]?.active);
  const toggleDir = useWorkspace((s) => s.toggleDir);
  const openFile = useWorkspace((s) => s.openFile);
  if (!entries)
    return depth === 0 ? <div className="px-3 py-1 text-muted-foreground">Loading…</div> : null;
  if (depth === 0 && entries.length === 0) {
    return (
      <div className="px-3 py-2 text-muted-foreground">
        Empty repo. Right-click to create a file.
      </div>
    );
  }
  return (
    <ul role={depth === 0 ? undefined : 'group'}>
      {entries.map((e) => {
        const p = join(path, e.name);
        const isDir = e.type === 'dir';
        const open = isDir && !!expanded?.[p];
        return (
          <li
            key={p}
            role="treeitem"
            aria-expanded={isDir ? open : undefined}
            aria-selected={p === active}
          >
            <button
              onClick={() =>
                isDir
                  ? void toggleDir(tableId, p)
                  : e.type === 'file'
                    ? void openFile(tableId, p)
                    : undefined
              }
              onContextMenu={(ev) => onMenu(ev, p, e.type)}
              className={`flex w-full items-center gap-1.5 truncate rounded-md py-1 pr-2 text-left hover:bg-accent/70 ${
                p === active ? 'bg-accent font-medium text-foreground' : ''
              } ${e.ignored ? 'text-muted-foreground' : 'text-foreground'}`}
              style={{ paddingLeft: 6 + depth * 14 }}
              title={e.type === 'symlink' ? `${p} (symlink, not followed)` : p}
            >
              <ChevronRight
                className={`size-3.5 shrink-0 text-muted-foreground transition-transform ${isDir ? '' : 'invisible'} ${open ? 'rotate-90' : ''}`}
              />
              {isDir ? (
                <Folder className="size-3.5 shrink-0 text-muted-foreground" />
              ) : (
                <FileIcon className="size-3.5 shrink-0 text-muted-foreground" />
              )}
              <span className="truncate">{e.name}</span>
              {e.type === 'symlink' && (
                <Link2 className="size-3 shrink-0 text-muted-foreground" aria-label="symlink" />
              )}
            </button>
            {open && <Dir tableId={tableId} path={p} depth={depth + 1} onMenu={onMenu} />}
          </li>
        );
      })}
    </ul>
  );
}
