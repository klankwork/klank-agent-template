import { defineSkill } from 'eve/skills';
import { KLANK_PLUGIN, KLANK_SKILLS } from './skills/klank.generated';

/** How this deployment differs from the plugin's setup, read before the plugin's own text. */
const PREAMBLE = `> In this deployment: you connect with your own agent key, so there is no \`use_agent\` step. The Klank tools are on the \`klank\` connection; find them with \`eve__search\`. The \`klank-setup\` skill, the plugin's \`scripts/\`, and \`klank_api\` are not installed. Where this skill points to them, use the Klank tools you have, or \`raise_block\` if none fits.

`;

/** Klank's own worker loop, from its agent plugin at the pinned commit. */
export function klankWorkerSkill() {
  const skill = KLANK_SKILLS['klank-worker'];
  return defineSkill({
    description: skill.description,
    content: PREAMBLE + skill.content,
    metadata: { source: `${KLANK_PLUGIN.repo}@${KLANK_PLUGIN.ref}` },
  });
}
