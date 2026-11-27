// A conversation as readable Markdown (copy, share, archive).
export function toMarkdown(session, { assistant = 'Assistante' } = {}) {
  const out = [`# ${session.title}`, ''];
  const meta = [session.mode === 'work' ? `Travail${session.folder ? ` · ${session.folder}` : ''}` : 'Discussion', session.model, new Date(session.created).toLocaleString('fr-FR')].filter(Boolean);
  out.push(`_${meta.join(' · ')}_`, '');
  const calls = new Map();
  for (const m of session.messages) {
    if (m.role === 'user' && !m.synthetic) {
      out.push('## Toi', '', String(m.shown ?? m.content), '');
      if (m.attachments?.length) out.push(`_Pièces jointes : ${m.attachments.map(a => a.name).join(', ')}_`, '');
    } else if (m.role === 'assistant') {
      if (m.content?.trim()) out.push(`## ${assistant}`, '', m.content.trim(), '');
      for (const c of m.tool_calls || []) { calls.set(c.id, c); out.push(`- \`${c.function.name}\` ${String(c.function.arguments).slice(0, 160)}`); }
      if (m.tool_calls?.length) out.push('');
    } else if (m.role === 'tool') {
      const call = calls.get(m.tool_call_id);
      out.push(`  > résultat${call ? ` de ${call.function.name}` : ''} : ${String(m.content).slice(0, 600).replace(/\n/g, ' ')}`, '');
    }
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}
