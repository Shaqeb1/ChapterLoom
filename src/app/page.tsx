import { cookies, headers } from "next/headers";
import { ManuscriptWorkspace } from "../components/manuscript-workspace.tsx";
import { getLastRecoveryNotice, getRuntimeDatabase } from "../db/runtime.ts";
import { isAppServiceError } from "../domain/errors.ts";
import { assertAllowedHostHeader, issueLaunchToken } from "../security/local-request.ts";
import { createManuscriptService } from "../services/manuscript-service.ts";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const headerList = await headers();
  try {
    assertAllowedHostHeader(headerList);
  } catch (error) {
    const message = isAppServiceError(error)
      ? error.message
      : "Access rejected by local loopback host check.";
    return (
      <main className="mx-auto flex min-h-dvh max-w-2xl flex-col justify-center px-6 py-16">
        <h1 className="font-serif text-3xl text-[#7e251c]">Local Host Rejected</h1>
        <p className="mt-3 text-sm text-[#5c564c]">{message}</p>
      </main>
    );
  }

  const conn = await getRuntimeDatabase();
  const service = createManuscriptService(conn.sqlite);
  const seedResult = service.ensureFirstManuscriptSeed();
  const projects = service.listProjects();
  // A bookmark is only a hint. Resolve both IDs against active, owned rows.
  const [lastProject, lastScene] = (await cookies()).get("studio-resume")?.value.split(".") ?? [];
  const activeProjectId = projects.find(p => p.id === lastProject)?.id ?? seedResult.projectId;
  const initialTree = activeProjectId ? service.getProjectTree(activeProjectId) : null;
  const initialEntities = activeProjectId ? service.listEntities({ projectId: activeProjectId }) : [];
  const initialWorldTimePoints = activeProjectId ? service.listWorldTimePoints({ projectId: activeProjectId }) : [];
  const scenes = initialTree?.books.flatMap(b => b.chapters.flatMap(c => c.scenes)) ?? [];
  const firstSceneId = scenes.find(s => s.projectId === lastProject && s.id === lastScene)?.id ?? scenes[0]?.id;
  const initialScene = firstSceneId && activeProjectId ? service.getScene(firstSceneId, activeProjectId) : null;
  const initialRecoveryNotice = getLastRecoveryNotice(conn.dataDirectory);
  const launchToken = issueLaunchToken();

  return (
    <ManuscriptWorkspace
      initialProjects={projects}
      initialTree={initialTree}
      initialEntities={initialEntities}
      initialWorldTimePoints={initialWorldTimePoints}
      initialScene={initialScene}
      initialRecoveryNotice={initialRecoveryNotice?.message ?? null}
      initialLaunchToken={launchToken}
    />
  );
}
