// Editors for the portable harness. All user content is assigned as text/value.
export function integrationViews({ ctx, h, row, group, fold, toggle, select, refresh, confirm }) {
  const button = (text, run) => { const b = h('button', 'btn-secondary', text); b.type = 'button'; if (run) b.addEventListener('click', run); return b; };
  const field = (form, title, value = '', { multiline = false, secret = false, sensitive = false, hint = '', required = false, max = 12000 } = {}) => {
    const label = h('label', 'integration-field'); label.append(h('span', '', title));
    const input = h(multiline ? 'textarea' : 'input'); input.value = value ?? ''; input.setAttribute('aria-label', title);
    if (!multiline) input.type = secret ? 'password' : 'text';
    if (sensitive) input.dataset.sensitive = 'true';
    input.maxLength = max; input.required = required; input.autocomplete = 'off'; input.spellcheck = false;
    if (multiline) input.rows = 5;
    label.append(input); if (hint) label.append(h('small', 'hint', hint)); form.append(label); return input;
  };
  const choice = (form, title, options, value) => {
    const label = h('div', 'integration-field'); label.append(h('span', '', title));
    const control = select(options, value, () => {}, title); label.append(control); form.append(label); return control.querySelector('select');
  };
  const feedback = form => { const e = h('p', 'integration-feedback'); e.setAttribute('role', 'status'); e.setAttribute('aria-live', 'polite'); form.append(e); return e; };
  const perform = async (form, out, run, success) => {
    const controls = [...form.querySelectorAll('button')]; controls.forEach(b => b.disabled = true); out.textContent = 'En cours…'; out.classList.remove('error');
    try { const result = await run(); out.textContent = success || 'Enregistré. Les prochains messages utilisent ce réglage.'; return result; }
    catch (e) { out.textContent = e.message; out.classList.add('error'); return null; }
    finally { controls.forEach(b => b.disabled = false); }
  };
  const section = (title, content) => { const s = h('section', 'sgroup'); s.append(h('h2', 'sgroup-title', title), content); return s; };
  const error = text => group('Réglages indisponibles', [row({ title: 'Ouvre OPPY sur ce PC', desc: text || 'Ces réglages se modifient depuis le navigateur de cette installation.' })]);
  const json = (text, label) => { try { return JSON.parse(text || '{}'); } catch { throw new Error(`${label} : JSON invalide.`); } };
  const send = (url, method, body) => ctx.api(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

  function assistant(data) {
    if (!data) return [error()];
    const a = data.assistant; const form = h('form', 'integration-form');
    const name = field(form, 'Nom de l’assistant', a.name, { required: true, max: 80 });
    form.append(h('h2', 'sgroup-title', 'Base commune'));
    form.append(h('p', 'hint', 'Le texte actif est chargé ci-dessous. Modifie-le directement : il guide Discuter et Travailler. Le profil d’origine reste disponible pour revenir en arrière.'));
    const initialPrompt = data.basePrompt ?? a.systemPrompt;
    const prompt = field(form, 'Prompt système', initialPrompt, { multiline: true, max: 100000, hint: 'Une base courte laisse davantage de contexte aux échanges et au projet. Aucun réglage de ce texte ne change la capacité du modèle ou ses permissions.' });
    prompt.classList.add('prompt-editor'); prompt.rows = 16;
    const templates = h('div', 'sactions');
    const load = values => {
      prompt.value = values.systemPrompt; chat.value = values.chatInstructions; work.value = values.workInstructions;
      updatePreview(); prompt.focus(); out.textContent = 'Texte chargé dans l’éditeur. Enregistre pour l’appliquer.';
    };
    if (data.recommended) templates.append(button('Charger la base recommandée', () => load(data.recommended)));
    templates.append(button('Reprendre le profil d’origine', () => load({ systemPrompt: data.defaultPrompt || '', chatInstructions: chat.value, workInstructions: work.value })));
    form.append(templates, h('h2', 'sgroup-title', 'Compléments par mode'));
    const chat = field(form, 'Instructions en discussion', a.chatInstructions, { multiline: true, max: 30000, hint: 'Ajoutées à la base commune uniquement dans Discuter. Facultatif.' });
    const work = field(form, 'Instructions en travail', a.workInstructions, { multiline: true, max: 30000, hint: 'Ajoutées à la base commune uniquement dans Travailler. Facultatif.' });
    const actions = h('div', 'sactions'); const save = button('Enregistrer le comportement'); save.type = 'submit';
    const reset = button('Rétablir le profil', async () => {
      if (!await confirm({ title: 'Rétablir le comportement ?', text: 'Le nom et les instructions personnalisées seront retirés. Le profil d’origine sera de nouveau utilisé.', ok: 'Rétablir' })) return;
      const result = await perform(form, out, () => send('/api/customization/assistant', 'PATCH', null));
      if (result) { ctx.state.assistant = result.assistant.name; await ctx.refreshStatus?.(); await refresh(); ctx.toast('Comportement rétabli.', 'ok'); }
    });
    actions.append(save, reset); form.append(actions); const out = feedback(form);
    form.addEventListener('submit', async e => { e.preventDefault();
      // An untouched inherited base stays inherited, including its live context.
      // An edited base replaces it exactly, including an intentionally empty text.
      const changed = prompt.value !== initialPrompt;
      const result = await perform(form, out, () => send('/api/customization/assistant', 'PATCH', { name: name.value,
        promptMode: changed ? 'replace' : a.promptMode, systemPrompt: changed ? prompt.value : a.systemPrompt,
        chatInstructions: chat.value, workInstructions: work.value }));
      if (result) {
        ctx.state.assistant = result.assistant.name; await ctx.refreshStatus?.(); await refresh(); ctx.toast('Comportement enregistré.', 'ok');
      }
    });
    const nodes = [section('Comportement de l’assistant', form)];
    const chatPreview = h('pre', 'integration-preview'); chatPreview.dataset.promptPreview = 'chat';
    const workPreview = h('pre', 'integration-preview'); workPreview.dataset.promptPreview = 'work';
    const updatePreview = () => {
      chatPreview.textContent = [prompt.value, chat.value].filter(Boolean).join('\n\n');
      workPreview.textContent = [prompt.value, work.value].filter(Boolean).join('\n\n');
    };
    for (const input of [prompt, chat, work]) input.addEventListener('input', () => { updatePreview(); out.textContent = 'Modifications non enregistrées.'; });
    updatePreview();
    nodes.push(h('p', 'hint', 'Aperçu du texte dans l’éditeur, avant enregistrement. OPPY ajoute à chaque échange les outils disponibles, le dossier, les consignes du projet et le contexte utile. Les permissions se règlent dans Agent de code ; les limites du fournisseur et la fenêtre de contexte dépendent du modèle.'));
    nodes.push(fold('Aperçu en discussion', null, [chatPreview]));
    nodes.push(fold('Aperçu en travail', null, [workPreview]));
    if (data.defaultPrompt) nodes.push(fold('Prompt du profil d’origine', null, [h('pre', 'integration-preview', data.defaultPrompt)]));
    nodes.push(h('p', 'hint', 'Après enregistrement, ces instructions s’appliquent dès le prochain message, y compris dans les conversations existantes. L’historique est conservé.'));
    return nodes;
  }

  function connections(data, setup) {
    if (!data) return [error()];
    const host = h('div'); const providers = setup?.providers || [];
    const edit = (entry = null) => {
      host.replaceChildren(); const form = h('form', 'integration-form');
      form.append(h('h2', 'sgroup-title', entry ? `Modifier ${entry.label}` : 'Ajouter une connexion'));
      const label = field(form, 'Nom de la connexion', entry?.label, { required: true, max: 80 });
      const provider = choice(form, 'Service', [['custom', 'Adresse personnalisée / serveur local'], ...providers.map(p => [p.id, p.label])], entry?.provider || 'custom');
      if (![...provider.options].some(o => o.value === provider.value)) provider.value = 'custom';
      const url = field(form, 'Adresse de l’API', entry?.url || 'http://127.0.0.1:11434', { required: true, max: 2000, hint: 'Ollama, LM Studio ou une API distante en HTTPS. Le suffixe /v1 est accepté.' });
      const protocol = choice(form, 'Protocole', [['openai', 'Compatible OpenAI'], ['anthropic', 'Anthropic Messages']], entry?.protocol || 'openai');
      const key = field(form, 'Clé API', '', { secret: true, max: 4096, hint: entry?.hasKey ? 'Une clé est enregistrée. Laisse ce champ vide pour la conserver.' : 'Facultative pour un serveur local.' });
      const model = field(form, 'Identifiant du modèle', entry?.model, { max: 200, hint: 'Facultatif : teste la connexion pour choisir dans sa liste.' });
      const offered = choice(form, 'Modèles disponibles', [['', 'Tester la connexion pour charger la liste']], '');
      offered.addEventListener('change', () => { if (offered.value) model.value = offered.value; });
      const showProvider = () => { const p = providers.find(p => p.id === provider.value); url.readOnly = Boolean(p); if (p) { url.value = p.url; protocol.value = p.protocol || 'openai'; if (!label.value) label.value = p.label; } };
      provider.addEventListener('change', showProvider); showProvider();
      const payload = () => ({ ...(entry ? { id: entry.id } : {}), label: label.value, ...(provider.value !== 'custom' ? { provider: provider.value } : { url: url.value }), protocol: protocol.value, ...(key.value ? { apiKey: key.value } : {}), model: model.value });
      const actions = h('div', 'sactions');
      const test = button('Tester la connexion', async () => {
        const result = await perform(form, out, async () => { const result = await send('/api/setup/test', 'POST', payload()); if (!result.ok) throw new Error(result.error || 'Connexion impossible.'); return result; }, 'Connexion réussie. Choisis un modèle puis enregistre.');
        if (result) {
          offered.replaceChildren(new Option('Choisir un modèle', ''), ...(result.models || []).map(m => new Option(m.name || m.id, m.id)));
          if (!model.value && result.models?.length) { model.value = result.models[0].id; offered.value = model.value; }
        }
      });
      const save = button('Enregistrer et utiliser'); save.type = 'submit';
      actions.append(test, save, button('Fermer', () => host.replaceChildren())); form.append(actions); const out = feedback(form);
      form.addEventListener('submit', async e => { e.preventDefault(); const result = await perform(form, out, () => send('/api/connections', 'POST', payload()));
        if (result) { key.value = ''; if (result.prefs) ctx.state.prefs = result.prefs; await ctx.refreshStatus?.(); await refresh(); }
      }); host.append(form); label.focus();
    };
    const rows = (data.connections || []).map(entry => {
      const actions = h('div', 'sactions');
      if (!entry.active) actions.append(button('Utiliser', ctx.action(async () => { const result = await send(`/api/connections/${entry.id}/activate`, 'POST', {}); if (result.prefs) ctx.state.prefs = result.prefs; await ctx.refreshStatus?.(); await refresh(); })));
      actions.append(button('Modifier', () => edit(entry)));
      if (!entry.active) actions.append(button('Supprimer', ctx.action(async () => {
        if (!await confirm({ title: `Supprimer ${entry.label} ?`, text: 'La connexion et sa clé seront retirées de ce PC.', ok: 'Supprimer', danger: true })) return;
        await send(`/api/connections/${entry.id}`, 'DELETE'); await refresh();
      })));
      return row({ title: entry.label, desc: `${entry.url}${entry.model ? ' · ' + entry.model : ''}${entry.hasKey ? ' · clé enregistrée' : ''}`, right: actions, tone: entry.active ? 'ok' : '' });
    });
    const add = button('Ajouter une connexion', () => edit());
    return [data.error ? h('p', 'sform-err', data.error) : null,
      group('Connexions enregistrées', rows.length ? rows : [row({ title: 'Aucune connexion enregistrée', desc: 'La connexion du profil reste disponible. Ajoute tes services pour passer de l’un à l’autre.' })]), add, host,
      h('p', 'hint', 'La connexion active est commune aux conversations. Les modèles locaux gardent les échanges sur ton ordinateur ; un service distant reçoit les messages et les résultats d’outils nécessaires à la réponse.')].filter(Boolean);
  }

  function servers(data) {
    if (!data) return [error()];
    const host = h('div');
    const edit = (entry = null) => {
      host.replaceChildren(); const c = entry?.config || {}; const form = h('form', 'integration-form');
      form.append(h('h2', 'sgroup-title', entry ? `Modifier ${entry.name}` : 'Ajouter un serveur MCP'));
      const name = field(form, 'Identifiant du serveur', entry?.name, { required: true, max: 64, hint: 'Lettres, chiffres, tirets et underscores.' }); name.disabled = Boolean(entry);
      const label = field(form, 'Nom affiché', c.label || entry?.name, { max: 80 });
      const description = field(form, 'Description du serveur', c.description, { max: 2000 });
      const type = choice(form, 'Transport', [['stdio', 'Programme local (stdio)'], ['http', 'Serveur HTTP MCP'], ['sse', 'Serveur SSE MCP (ancien transport)']], c.type || (c.url ? 'http' : 'stdio'));
      const commandBox = h('div'); const urlBox = h('div'); form.append(commandBox, urlBox);
      const command = field(commandBox, 'Commande', c.command, { max: 2000, hint: 'Exemples : npx, uvx, node. Le programme doit être installé sur ce PC.' });
      const args = field(commandBox, 'Arguments (un par ligne)', (c.args || []).join('\n'), { multiline: true }); args.rows = 3;
      const cwd = field(commandBox, 'Dossier de lancement', c.cwd, { max: 2000 });
      const url = field(urlBox, 'URL du serveur MCP', c.url, { max: 2000, hint: 'Adresse du point HTTP ou SSE fournie par le serveur.' });
      const secretsHint = 'Objet JSON de paires nom/valeur. Une valeur vide conserve un secret enregistré ; null le supprime. Si l’adresse HTTP change, ressaisis ou supprime les en-têtes secrets.';
      const env = field(commandBox, 'Variables d’environnement (JSON)', JSON.stringify(c.env || {}, null, 2), { multiline: true, sensitive: true, hint: secretsHint });
      const headers = field(urlBox, 'En-têtes HTTP (JSON)', JSON.stringify(c.headers || {}, null, 2), { multiline: true, sensitive: true, hint: secretsHint });
      const showType = () => { commandBox.hidden = type.value !== 'stdio'; urlBox.hidden = type.value === 'stdio'; }; type.addEventListener('change', showType); showType();
      const selectedModes = Array.isArray(c.modes) && !c.modes.length ? 'none' : c.modes?.length === 1 ? c.modes[0] : 'both';
      const modes = choice(form, 'Disponible dans', [['both', 'Discussion et travail'], ['chat', 'Discussion'], ['work', 'Travail'], ['none', 'Aucun mode']], selectedModes);
      const initialDefault = c.default === undefined ? 'auto' : c.default === true || (Array.isArray(c.default) && c.default.length === 2) ? 'all' : c.default === false || (Array.isArray(c.default) && !c.default.length) ? 'none' : c.default[0];
      const defaultTools = choice(form, 'Outils proposés dans les nouvelles conversations', [['auto', 'Automatique selon le nombre d’outils'], ['all', 'Toujours dans les modes autorisés'], ['chat', 'Discussion seulement'], ['work', 'Travail seulement'], ['none', 'Jamais par défaut']], initialDefault);
      const approval = choice(form, 'Accord avant chaque appel', [['yes', 'Demander mon accord'], ['no', 'Suivre les permissions du travail']], c.approval === false ? 'no' : 'yes');
      const enabled = choice(form, 'État du serveur', [['yes', 'Activé'], ['no', 'Désactivé']], c.enabled === false ? 'no' : 'yes');
      const timeout = field(form, 'Délai commun (ms)', c.timeout ?? '', { max: 7, hint: 'Facultatif : vide, chaque opération utilise son délai par défaut.' }); timeout.type = 'number'; timeout.min = '100'; timeout.max = '600000';
      const actions = h('div', 'sactions'); const save = button('Enregistrer le serveur'); save.type = 'submit'; actions.append(save, button('Fermer', () => host.replaceChildren())); form.append(actions); const out = feedback(form);
      form.addEventListener('submit', async e => { e.preventDefault();
        const result = await perform(form, out, () => {
          // Keep options not exposed by the form when editing an existing server.
          const advanced = Object.fromEntries(['callTimeout', 'startTimeout', 'maxResult', 'dropArgs', 'reconnect', 'maxReconnect', 'retryBase', 'reconnectBase']
            .filter(key => Object.hasOwn(c, key)).map(key => [key, c[key]]));
          const defaults = defaultTools.value === initialDefault && Object.hasOwn(c, 'default') ? { default: c.default }
            : defaultTools.value === 'auto' ? {} : { default: defaultTools.value === 'all' ? true : defaultTools.value === 'none' ? false : [defaultTools.value] };
          const config = { ...advanced, ...defaults, label: label.value, description: description.value,
            modes: modes.value === 'both' ? ['chat', 'work'] : modes.value === 'none' ? [] : [modes.value],
            approval: approval.value === 'yes', enabled: enabled.value === 'yes', ...(timeout.value ? { timeout: Number(timeout.value) } : {}),
            ...(type.value === 'stdio' ? { command: command.value, args: args.value.split('\n').filter(Boolean), ...(cwd.value ? { cwd: cwd.value } : {}), env: json(env.value, 'Variables d’environnement') } : { type: type.value, url: url.value, headers: json(headers.value, 'En-têtes HTTP') }) };
          return send(`/api/customization/mcp/${encodeURIComponent(name.value)}`, 'PUT', config);
        });
        if (result) { env.value = '{}'; headers.value = '{}'; await ctx.refreshStatus?.(); await refresh(); }
      }); host.append(form); if (!entry) name.focus();
    };
    const rows = data.mcpServers.map(entry => {
      const actions = h('div', 'sactions'); const c = entry.config;
      actions.append(button('Modifier', () => edit(entry)), button('Supprimer', ctx.action(async () => {
        if (!await confirm({ title: `Supprimer ${c.label || entry.name} ?`, text: 'Ses outils ne seront plus disponibles. Le profil d’origine sera conservé.', ok: 'Supprimer', danger: true })) return;
        await send(`/api/customization/mcp/${encodeURIComponent(entry.name)}`, 'DELETE'); await ctx.refreshStatus?.(); await refresh();
      })));
      const status = entry.status; const state = typeof status === 'string' ? status : status?.state;
      return row({ title: c.label || entry.name, desc: `${c.url || [c.command, ...(c.args || [])].join(' ')} · ${c.enabled === false ? 'désactivé' : state || 'activé'}${entry.inherited ? ' · profil d’origine' : ''}`, right: actions, tone: state === 'error' ? 'error' : '' });
    });
    const importer = h('form', 'integration-form'); const source = field(importer, 'Configuration MCP à importer (JSON)', '', { multiline: true, sensitive: true, max: 60000, hint: 'Colle un objet contenant mcpServers (format courant) ou mcp (format OpenCode). Les noms déjà présents seront mis à jour.' });
    const load = button('Importer les serveurs'); load.type = 'submit'; importer.append(load); const out = feedback(importer);
    importer.addEventListener('submit', async e => { e.preventDefault(); if (await perform(importer, out, () => send('/api/customization/mcp/import', 'POST', json(source.value, 'Configuration MCP')))) { source.value = ''; await ctx.refreshStatus?.(); await refresh(); } });
    return [group('Serveurs MCP', rows.length ? rows : [row({ title: 'Aucun serveur MCP', desc: 'Ajoute un programme local ou l’adresse d’un serveur pour donner de nouveaux outils au modèle.' })]),
      button('Ajouter un serveur MCP', () => edit()), host, fold('Importer une configuration existante', null, [importer]),
      h('p', 'hint', 'Un serveur local exécute un programme avec les droits de ton compte. Ajoute des serveurs de confiance. Les secrets saisis sont conservés dans le dossier de données local.')];
  }

  function tools(data) {
    if (!data) return [error()];
    return [h('p', 'hint', 'Active les outils, adapte leur description pour le modèle et consulte les paramètres attendus. Pour ajouter un nouvel outil, branche son serveur MCP.'),
      ...data.tools.map(tool => {
        const form = h('form', 'integration-form');
        const desc = field(form, `Description de ${tool.name}`, tool.description, { multiline: true, max: 4000 });
        const available = tool.availableModes || ['chat', 'work'];
        const modeOptions = [...(available.length === 2 ? [['both', 'Discussion et travail']] : []), ...available.map(mode => [mode, mode === 'chat' ? 'Discussion seulement' : 'Travail seulement']), ['none', 'Aucun mode']];
        const modes = choice(form, `Modes de ${tool.name}`, modeOptions, Array.isArray(tool.modes) && !tool.modes.length ? 'none' : tool.modes?.length === 1 ? tool.modes[0] : 'both');
        const actions = h('div', 'sactions'); const save = button('Enregistrer la description'); save.type = 'submit';
        actions.append(save, button('Rétablir', async () => { if (await perform(form, out, () => send(`/api/customization/tools/${encodeURIComponent(tool.name)}`, 'PATCH', null))) await refresh(); }));
        form.append(actions); const out = feedback(form);
        form.addEventListener('submit', async e => { e.preventDefault(); await perform(form, out, () => send(`/api/customization/tools/${encodeURIComponent(tool.name)}`, 'PATCH', { description: desc.value, modes: modes.value === 'both' ? ['chat', 'work'] : modes.value === 'none' ? [] : [modes.value] })); });
        const details = fold(`${tool.label || tool.name} · ${tool.enabled ? 'actif' : 'désactivé'}`, null, [form, fold('Paramètres attendus', null, [h('pre', 'integration-preview', JSON.stringify(tool.parameters || {}, null, 2))])]);
        const control = toggle({ checked: tool.enabled, label: `Activer ${tool.name}`, onChange: async enabled => { await send(`/api/customization/tools/${encodeURIComponent(tool.name)}`, 'PATCH', { enabled }); await refresh(); } });
        const wrapper = h('section', 'integration-tool'); wrapper.append(row({ title: tool.name, right: control }), details); return wrapper;
      })];
  }
  return { assistant, connections, servers, tools };
}
