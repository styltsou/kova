import { defaultFilter } from "cmdk";
import type { CommandGroup } from "@/features/palette/commands/types";

/** Without a query, the groups as they are; with one, matching commands, best group first. */
export function rankGroups(groups: CommandGroup[], query: string): CommandGroup[] {
  const search = query.trim();
  if (!search) {
    return groups.map((group) => ({
      ...group,
      commands: group.commands.filter((command) => !command.searchOnly),
    }));
  }
  return groups
    .map((group) => {
      const scored = group.commands
        .map((command) => ({
          command,
          score: defaultFilter(command.label, search, command.keywords),
        }))
        .filter((entry) => entry.score > 0)
        .sort((a, b) => b.score - a.score);
      return {
        group: { ...group, commands: scored.map((entry) => entry.command) },
        best: scored[0]?.score ?? 0,
      };
    })
    .filter((entry) => entry.group.commands.length > 0)
    .sort((a, b) => b.best - a.best)
    .map((entry) => entry.group);
}
