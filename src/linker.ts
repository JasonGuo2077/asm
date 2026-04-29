import {
  access,
  cp,
  lstat,
  mkdir,
  readdir,
  readFile,
  rm,
  symlink,
} from "fs/promises";
import { join } from "path";
import { parseFrontmatter, resolveVersion } from "./utils/frontmatter";
import type { InstallStrategy } from "./utils/types";

export interface LinkableSkill {
  /** Absolute path to the skill directory */
  absPath: string;
  /** Directory name (basename) */
  dirName: string;
  /** Skill name from SKILL.md frontmatter */
  name: string;
  /** Skill version from SKILL.md frontmatter */
  version: string;
}

export async function validateLinkSource(
  absPath: string,
): Promise<{ name: string; version: string }> {
  // Check path exists and is a directory
  let stats;
  try {
    stats = await lstat(absPath);
  } catch {
    throw new Error(`Path does not exist: ${absPath}`);
  }

  if (!stats.isDirectory()) {
    throw new Error(`Path is not a directory: ${absPath}`);
  }

  // Check for SKILL.md
  const skillMdPath = join(absPath, "SKILL.md");
  let content: string;
  try {
    content = await readFile(skillMdPath, "utf-8");
  } catch {
    throw new Error(`No SKILL.md found in ${absPath}`);
  }

  // Parse frontmatter
  const fm = parseFrontmatter(content);
  if (!fm.name) {
    throw new Error(
      `Invalid SKILL.md in ${absPath}: missing "name" in frontmatter`,
    );
  }

  return {
    name: fm.name,
    version: resolveVersion(fm),
  };
}

export async function createLink(
  sourcePath: string,
  targetDir: string,
  name: string,
  force: boolean,
  strategy: InstallStrategy = "symlink",
): Promise<"symlink" | "copy"> {
  const targetPath = join(targetDir, name);

  // Check if target already exists
  let exists = false;
  try {
    await access(targetPath);
    exists = true;
  } catch {
    // doesn't exist — good
  }

  if (exists) {
    if (!force) {
      throw new Error(
        `Target already exists: ${targetPath}. Use --force to overwrite.`,
      );
    }
    // Remove existing
    await rm(targetPath, { recursive: true, force: true });
  }

  // Ensure the parent directory exists
  await mkdir(targetDir, { recursive: true });

  if (strategy === "copy") {
    // Hard copy for providers that cannot follow symlinks (e.g. Kiro)
    await cp(sourcePath, targetPath, { recursive: true });
    return "copy";
  }

  // Default: create symlink
  await symlink(sourcePath, targetPath, "dir");
  return "symlink";
}

/**
 * Recursively scan subdirectories of `absPath` for SKILL.md files.
 * Returns an array of linkable skills found. Scans up to `maxDepth` levels
 * deep (default 5), matching the behavior of `discoverSkills` in installer.ts.
 * Directories that contain a SKILL.md are not recursed into further.
 */
export async function discoverLinkableSkills(
  absPath: string,
  maxDepth: number = 5,
): Promise<LinkableSkill[]> {
  // Verify path exists and is a directory
  let stats;
  try {
    stats = await lstat(absPath);
  } catch {
    throw new Error(`Path does not exist: ${absPath}`);
  }

  if (!stats.isDirectory()) {
    throw new Error(`Path is not a directory: ${absPath}`);
  }

  const skills: LinkableSkill[] = [];

  async function walk(dir: string, depth: number) {
    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch {
      return;
    }

    for (const entry of entries) {
      // Skip hidden directories and node_modules
      if (entry.startsWith(".") || entry === "node_modules") continue;

      const fullPath = join(dir, entry);
      try {
        const s = await lstat(fullPath);
        if (!s.isDirectory()) continue;
      } catch {
        continue;
      }

      const childDepth = depth + 1;
      const skillMdPath = join(fullPath, "SKILL.md");
      try {
        const content = await readFile(skillMdPath, "utf-8");
        const fm = parseFrontmatter(content);
        if (fm.name) {
          skills.push({
            absPath: fullPath,
            dirName: entry,
            name: fm.name,
            version: resolveVersion(fm),
          });
        }
        // Don't recurse into directories that have SKILL.md
      } catch {
        // No SKILL.md here — recurse deeper if within depth limit
        if (childDepth < maxDepth) {
          await walk(fullPath, childDepth);
        }
      }
    }
  }

  await walk(absPath, 0);
  skills.sort((a, b) => a.name.localeCompare(b.name));
  return skills;
}
