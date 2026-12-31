import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mainRuntimeUrl } from '../../runtime-paths.js';
import type { BundledSkill } from '../../skills/skills.js';
const root = fileURLToPath(new URL('../bundled-skills/marimo/', mainRuntimeUrl));
export function marimoSkills(): BundledSkill[] {
  return ['marimo-notebook', 'marimo-pair', 'anywidget-generator'].map(name => {
    const directory = path.join(root, name), files: Record<string, string> = {};
    for (const item of readdirSync(directory, { withFileTypes: true })) if (item.isDirectory() && ['references', 'reference'].includes(item.name)) {
      for (const file of readdirSync(path.join(directory, item.name))) if (/^[a-zA-Z0-9_-]+\.md$/.test(file)) files[`${item.name}/${file}`] = readFileSync(path.join(directory, item.name, file), 'utf8');
    }
    return { markdown: readFileSync(path.join(directory, 'SKILL.md'), 'utf8'), files };
  });
}
