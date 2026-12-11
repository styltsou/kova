import { Ellipsis, Folder } from "lucide-react";
import { fitBreadcrumbs } from "@/app/title-bar/breadcrumb-fit";
import { useElementSize } from "@/hooks/use-element-size";
import { Tip } from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { basename, breadcrumbs, parentPath, type Breadcrumb as Crumb } from "@/lib/format";
import { cn } from "@/lib/utils";

interface BreadcrumbProps {
  /** The folder being browsed (the root, in All photos). */
  folder: string | null;
  /** The photo open in the viewer. It becomes the last segment, after its folder. */
  file: string | null;
  home: string | null;
  /** A folder segment (or an entry of the "…" menu) was chosen. */
  onSelect: (path: string) => void;
}

// A text slash, like the path it stands for: it lines up with the names without any nudging.
const separator = (
  <span
    aria-hidden="true"
    className="shrink-0 px-0.5 text-[13px] leading-8 text-muted-foreground/60 select-none"
  >
    /
  </span>
);

/**
 * The path of where you are, in the title bar. Names that are too long are cut with an ellipsis,
 * and when the path still does not fit its middle folds into a "…" menu (see `fitBreadcrumbs`).
 * With the viewer open the photo's own name ends the path, instead of the viewer showing it.
 */
export function Breadcrumb({ folder, file, home, onSelect }: BreadcrumbProps) {
  const [navRef, { width }] = useElementSize<HTMLElement>();

  const shownFolder = file ? parentPath(file) : folder;
  const crumbs: Crumb[] = shownFolder ? breadcrumbs(shownFolder, home) : [];
  if (file) crumbs.push({ name: basename(file), path: file });

  const { head, hidden, tail } = fitBreadcrumbs(crumbs, width);
  const lastPath = crumbs[crumbs.length - 1]?.path;
  const rootFirst = crumbs[0]?.name === "/";

  const renderCrumb = (crumb: Crumb) => {
    const isLast = crumb.path === lastPath;
    const first = crumb === head[0];
    // Outside the home folder the path starts at the root segment, which is itself a slash.
    const afterRoot = rootFirst && crumb === crumbs[1];
    return (
      <li
        key={crumb.path}
        // The first segment (Home) never shrinks; the others are cut evenly if the estimate in
        // `fitBreadcrumbs` was a little short.
        className={cn("flex h-8 min-w-0 items-center", first && "shrink-0")}
      >
        {!first && !afterRoot ? separator : null}
        {isLast ? (
          <Tip label={crumb.path}>
            {file ? (
              <span
                aria-current="page"
                className="truncate px-1.5 text-[13px] leading-8 font-semibold tracking-tight text-foreground"
              >
                {crumb.name}
              </span>
            ) : (
              <h1
                id="gallery-heading"
                aria-current="page"
                className="truncate px-1.5 text-[13px] leading-8 font-semibold tracking-tight text-foreground"
              >
                {crumb.name}
              </h1>
            )}
          </Tip>
        ) : (
          <Tip label={crumb.path}>
            <button
              type="button"
              onClick={() => onSelect(crumb.path)}
              className="max-w-40 truncate rounded-sm px-1.5 text-[13px] leading-8 text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              {crumb.name}
            </button>
          </Tip>
        )}
      </li>
    );
  };

  return (
    // Takes the free space of the bar, so its width is what the path may use. Empty space in it
    // still drags the window, like the rest of the bar.
    <nav aria-label="Breadcrumb" ref={navRef} className="mr-2 ml-1.5 min-w-0 flex-1">
      <ol className="flex min-w-0 items-center">
        {head.map(renderCrumb)}
        {hidden.length > 0 ? (
          <li className="flex h-8 shrink-0 items-center">
            {rootFirst ? null : separator}
            <DropdownMenu>
              <Tip label="Show the folders in between">
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label={`Show ${hidden.length} more ${hidden.length === 1 ? "folder" : "folders"}`}
                    className="inline-flex h-6 w-7 items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 aria-expanded:text-foreground [&_svg]:size-3.5"
                  >
                    <Ellipsis />
                  </button>
                </DropdownMenuTrigger>
              </Tip>
              <DropdownMenuContent align="start" className="w-auto max-w-80 min-w-44">
                {hidden.map((crumb) => (
                  <DropdownMenuItem key={crumb.path} onSelect={() => onSelect(crumb.path)}>
                    <Folder />
                    <span className="truncate">{crumb.name}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </li>
        ) : null}
        {tail.map(renderCrumb)}
      </ol>
    </nav>
  );
}
