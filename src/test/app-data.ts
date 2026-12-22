import { vi } from "vitest";

export const data = (() => {
  const pictures = "/home/user/Pictures";
  const screenshots = "/home/user/Pictures/Screenshots";

  return {
    pictures,
    screenshots,
    many: "/home/user/Many",
    dirs: {
      pictures,
      screenshots,
      home: "/home/user",
      desktop: null,
      downloads: null,
      documents: "/home/user/Documents",
    },
    listings: {
      [pictures]: {
        path: pictures,
        folders: [{ path: screenshots, name: "Screenshots", imageCount: null }],
        images: [
          {
            path: `${pictures}/IMG_10.jpg`,
            name: "IMG_10.jpg",
            size: 300,
            modifiedAtMs: 1_000,
            kind: "jpeg",
          },
          {
            path: `${pictures}/IMG_2.jpg`,
            name: "IMG_2.jpg",
            size: 100,
            modifiedAtMs: 3_000,
            kind: "jpeg",
          },
          {
            path: `${pictures}/beach.jpg`,
            name: "beach.jpg",
            size: 200,
            modifiedAtMs: 2_000,
            kind: "jpeg",
          },
        ],
      },
      [screenshots]: {
        path: screenshots,
        folders: [],
        images: [
          {
            path: `${screenshots}/shot.png`,
            name: "shot.png",
            size: 50,
            modifiedAtMs: 500,
            kind: "png",
          },
        ],
      },
      "/home/user/Albums": {
        path: "/home/user/Albums",
        folders: [
          { path: screenshots, name: "Screenshots", imageCount: null },
          { path: "/home/user/Albums/Blank", name: "Blank", imageCount: null },
        ],
        images: [],
      },
      "/home/user/Empty": {
        path: "/home/user/Empty",
        folders: [],
        images: [],
      },
      "/home/user/Gone": {
        path: "/home/user/Gone",
        folders: [],
        images: [],
      },
      "/home/user/Many": {
        path: "/home/user/Many",
        folders: [],
        images: Array.from({ length: 300 }, (_, index) => ({
          path: `/home/user/Many/photo-${index}.jpg`,
          name: `photo-${index}.jpg`,
          size: 100,
          modifiedAtMs: 1_000,
          kind: "jpeg",
        })),
      },
    } as Record<string, { path: string; folders: unknown[]; images: unknown[] }>,
    metadata: [
      {
        path: `${pictures}/IMG_10.jpg`,
        width: 1200,
        height: 800,
        orientation: 1,
        dateTakenMs: 2_000,
      },
      {
        path: `${pictures}/IMG_2.jpg`,
        width: 800,
        height: 600,
        orientation: 1,
        dateTakenMs: 3_000,
      },
      {
        path: `${pictures}/beach.jpg`,
        width: 1000,
        height: 1000,
        orientation: 1,
        dateTakenMs: 1_000,
      },
    ],
  };
})();

export const searchData = (() => {
  const pictures = "/home/user/Pictures";
  const coverage = (kind: "full" | "partial" | "none", waiting = 0) => ({
    kind,
    searched: kind === "none" ? 0 : 4,
    waiting,
    unusable: 0,
    folders:
      kind === "none"
        ? []
        : [
            {
              path: pictures,
              state: "ready" as const,
              lastCompleteCheckMs: 1_000,
              lastCheckIncomplete: false,
              photos: 4 + waiting,
              ready: 4,
              unusable: 0,
            },
          ],
  });
  const hit = (path: string, name: string, score: number, modifiedAtMs: number) => ({
    path,
    name,
    size: 100,
    modifiedAtMs,
    kind: name.endsWith(".png") ? ("png" as const) : ("jpeg" as const),
    score,
    close: score >= 0.08,
  });
  const model = (ready: boolean) => ({
    id: "siglip2-base-224",
    name: "SigLIP 2 Base",
    summary: "Quick to index; best with everyday photos",
    sizeBytes: 412_000_000,
    license: "Apache-2.0",
    attribution: "Google",
    state: ready ? ("installed" as const) : ("absent" as const),
    downloadedBytes: 0,
    role: "active" as const,
    progress: null,
  });
  return {
    coverage,
    status: (ready: boolean) => ({
      model: model(ready),
      models: [model(ready)],
      activity: {
        runtime: "unloaded" as const,
        runtimeError: null,
        paused: false,
        progress: null,
        lastError: null,
        activeModel: "siglip2-base-224",
        incomingModel: null,
        switches: 0,
      },
      folders: ready ? [{ path: pictures }] : [],
      coverage: coverage(ready ? "full" : "none"),
      installing: false,
    }),
    results: (request: number, query: string) => ({
      request,
      query,
      generation: 1,
      hits: [
        hit(`${pictures}/beach.jpg`, "beach.jpg", 0.3, 2_000),
        hit(`${pictures}/Screenshots/shot.png`, "shot.png", 0.2, 500),
        hit(`${pictures}/IMG_10.jpg`, "IMG_10.jpg", 0.1, 1_000),
      ],
      staleSkipped: 0,
      validationExhausted: false,
      coverage: coverage("full"),
    }),
    /** Color results: `paths` in the order given, best first. */
    colorResults: (request: number, colors: string[], paths: string[], waiting = 0) => ({
      request,
      colors,
      hits: paths.map((path, index) => ({
        path,
        name: path.slice(path.lastIndexOf("/") + 1),
        size: 100,
        modifiedAtMs: 1_000 + index,
        kind: path.endsWith(".png") ? ("png" as const) : ("jpeg" as const),
        relevance: 0.9 - index * 0.1,
      })),
      coverage: { photos: paths.length + waiting, ready: paths.length, waiting, truncated: false },
    }),
  };
})();

/** Every bindings function the app tests replace. Spread over the real module in each test file. */
export function bindingsMock() {
  return {
    specialDirs: vi.fn(async () => data.dirs),
    copyMediaFiles: vi.fn(async (_paths: string[]) => undefined),
    // Nothing on the clipboard unless a test says so; a copy lands as "name copy.ext".
    clipboardMedia: vi.fn(async () => [] as string[]),
    pasteFiles: vi.fn(async (_folder: string) => ({ copied: [], failed: [], skipped: 0 })),
    copyFiles: vi.fn(async (paths: string[], folder: string) => ({
      copied: paths.map((path) => ({
        path,
        newPath: `${folder}/${path.slice(path.lastIndexOf("/") + 1).replace(/(\.[^.]*)?$/, " copy$1")}`,
        token: `copy:${path}`,
      })),
      failed: [],
      skipped: 0,
    })),
    launchTarget: vi.fn(async () => null),
    reveal: vi.fn(async () => undefined),
    openDefault: vi.fn(async () => undefined),
    listFolder: vi.fn(async (path: string) => {
      if (path === "/home/user/Gone") {
        throw { code: "notFound", message: "This location no longer exists." };
      }
      const listing = data.listings[path];
      if (!listing) throw { code: "notFound", message: "This location no longer exists." };
      return listing;
    }),
    folderSummary: vi.fn(async (path: string) => {
      if (path === data.screenshots) {
        return {
          photoCount: 1,
          videoCount: 0,
          folderCount: 0,
          previews: data.listings[path]?.images ?? [],
        };
      }
      return { photoCount: 0, videoCount: 0, folderCount: 0, previews: [] };
    }),
    folderHasMedia: vi.fn(async (path: string) => path === data.screenshots),
    imageDetails: vi.fn(async (path: string) =>
      path.endsWith("/IMG_2.jpg")
        ? {
            make: "Fujifilm",
            model: "X-T5",
            lens: "XF35mmF1.4 R",
            focalLengthMm: 35,
            aperture: 1.4,
            exposureTime: [1, 250],
            iso: 400,
          }
        : {
            make: null,
            model: null,
            lens: null,
            focalLengthMm: null,
            aperture: null,
            exposureTime: null,
            iso: null,
          },
    ),
    trashImages: vi.fn(async (paths: string[]) => ({
      trashed: paths.map((path) => ({ path, token: `tok:${path}` })),
      failed: [],
    })),
    moveFiles: vi.fn(async (paths: string[], folder: string) => ({
      moved: paths.map((path) => ({
        path,
        newPath: `${folder}/${path.slice(path.lastIndexOf("/") + 1)}`,
        token: `mov:${path}`,
      })),
      failed: [],
    })),
    createFolder: vi.fn(async (path: string, name: string) => ({
      path: `${path}/${name}`,
      token: null,
      warning: null,
      pathChanges: [],
    })),
    renameFolder: vi.fn(async (path: string, name: string) => ({
      path: `${path.slice(0, path.lastIndexOf("/"))}/${name}`,
      token: "folder-rename",
      warning: null,
      pathChanges: [{ from: path, to: `${path.slice(0, path.lastIndexOf("/"))}/${name}` }],
    })),
    renameMedia: vi.fn(async (path: string, name: string) => ({
      path: `${path.slice(0, path.lastIndexOf("/") + 1)}${name}.jpg`,
      token: "photo-rename",
      warning: null,
      pathChanges: [{ from: path, to: `${path.slice(0, path.lastIndexOf("/") + 1)}${name}.jpg` }],
    })),
    flattenFolder: vi.fn(async (path: string) => ({
      path,
      token: "folder-flatten",
      warning: null,
      pathChanges: [],
    })),
    trashFolder: vi.fn(async (path: string) => ({
      path,
      token: "folder-trash",
      warning: null,
      pathChanges: [],
    })),
    undoFileActions: vi.fn(async (tokens: string[]) => ({
      restored: tokens.map((token) => ({ token, path: token.replace(/^[a-z]+:/, "") })),
      failed: [],
    })),
    saveEdit: vi.fn(async (path: string, _edit: unknown, mode: string) => ({
      path: mode === "copy" ? path.replace(/\.jpg$/, "-edited.jpg") : path,
      token: mode === "replace" ? `save:${path}` : null,
      warnings: [],
      width: 600,
      height: 800,
    })),
    rotateImages: vi.fn(async (paths: string[]) => ({
      rotated: paths.map((path) => ({
        path,
        token: `rot:${path}`,
        warnings: [],
        width: 1,
        height: 1,
      })),
      failed: [],
    })),
    loadMetadata: vi.fn(async () => data.metadata),
    setVisible: vi.fn(async () => undefined),
    openTree: vi.fn(),
    setTreeSort: vi.fn(async () => undefined),
    closeTree: vi.fn(async () => undefined),
    // The default app icon, shown in the launcher (Linux with a `kova` launcher).
    appIconStatus: vi.fn(async () => ({ icon: "light" as const, support: "launcher" as const })),
    setAppIcon: vi.fn(async () => {
      throw new Error("setAppIcon is not expected in this test");
    }),
    // AI Search is not set up unless a test says otherwise.
    searchStatus: vi.fn(async () => searchData.status(false)),
    searchPhotos: vi.fn(async () => searchData.results(1, "beach")),
    searchNames: vi.fn(async () => ({ folders: [], files: [] })),
    cancelSearch: vi.fn(async () => undefined),
    // Color search finds beach.jpg, then IMG_10.jpg; ranking keeps the given photos reversed.
    colorSearch: vi.fn(async (request: number, colors: string[]) =>
      searchData.colorResults(request, colors, [
        "/home/user/Pictures/beach.jpg",
        "/home/user/Pictures/IMG_10.jpg",
      ]),
    ),
    // Colors filter word results and keep their order: the mock drops the second photo.
    colorRank: vi.fn(async (request: number, photos: string[], colors: string[]) =>
      searchData.colorResults(
        request,
        colors,
        photos.filter((_, index) => index !== 1),
      ),
    ),
    cancelColorSearch: vi.fn(async () => undefined),
    colorSearchWaiting: vi.fn(async () => 0),
    searchAddFolder: vi.fn(async (path: string) => ({ kind: "added", path, covers: [] })),
    searchRemoveFolder: vi.fn(async () => true),
    searchSetPaused: vi.fn(async () => undefined),
    searchCheckNow: vi.fn(async () => undefined),
    searchInstallModel: vi.fn(async () => undefined),
    searchCancelInstall: vi.fn(async () => undefined),
    searchRemoveModel: vi.fn(async () => undefined),
    searchUseModel: vi.fn(async () => "switching" as const),
    searchCancelSwitch: vi.fn(async () => true),
    onSearchStatus: vi.fn(async () => () => undefined),
    onSearchModelChanged: vi.fn(async () => () => undefined),
  };
}
