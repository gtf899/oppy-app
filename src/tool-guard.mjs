// Small JSON-schema subset used by builtins, not a permissive MCP schema emulator.
export function validateSchema(value, schema, location = 'arguments') {
  const fail = message => { throw new Error(`${location} : ${message}`); };
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail('objet requis');
    if (![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail('objet simple requis');
    for (const key of Object.keys(value)) {
      if (['__proto__', 'constructor', 'prototype'].includes(key)) fail('clé réservée');
      if (!Object.hasOwn(schema.properties || {}, key)) {
        if (schema.additionalProperties === false) fail(`champ inconnu « ${key} »`);
      } else validateSchema(value[key], schema.properties[key], `${location}.${key}`);
    }
    for (const key of schema.required || []) if (!Object.hasOwn(value, key)) fail(`champ requis « ${key} »`);
  } else if (schema.type === 'array') {
    if (!Array.isArray(value)) fail('liste requise');
    if (value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? Infinity)) fail('nombre d’éléments invalide');
    if (schema.items) value.forEach((item, index) => validateSchema(item, schema.items, `${location}[${index}]`));
  } else if (schema.type === 'string') {
    if (typeof value !== 'string') fail('texte requis');
    if (schema.nonblank && !value.trim()) fail('texte vide');
    if (value.length < (schema.minLength ?? 0) || value.length > (schema.maxLength ?? Infinity)) fail('longueur invalide');
    if (schema.noNul && value.includes('\0')) fail('caractère NUL interdit');
  } else if (schema.type === 'integer') {
    if (!Number.isSafeInteger(value)) fail('entier requis');
    if (value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity)) fail('entier hors limites');
  } else if (schema.type === 'boolean' && typeof value !== 'boolean') fail('booléen requis');
  if (schema.enum && !schema.enum.includes(value)) fail('valeur non admise');
}

export function validateTool(name, args, definition) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Arguments invalides : objet requis.');
  if (!definition) return; // External schemas belong to their MCP server.
  validateSchema(args, definition.function.parameters);
  if (name === 'read_file' && args.start !== undefined && args.end !== undefined && args.end < args.start)
    throw new Error('La dernière ligne précède la première.');
  if (name === 'update_plan') {
    if (args.items.filter(i => i.status === 'doing').length > 1) throw new Error('Une seule étape du plan peut être en cours.');
    const texts = args.items.map(i => i.text.trim());
    if (new Set(texts).size !== texts.length) throw new Error('Étapes du plan dupliquées.');
  }
  if (name === 'edit_file' && args.old_text === args.new_text) throw new Error('Le nouveau texte est identique.');
  if (name === 'write_file' && args.expected_revision !== undefined && !/^[a-f0-9]{64}$/.test(args.expected_revision)) throw new Error('expected_revision doit être la revision SHA-256 renvoyée par read_file.');
  if (name === 'web_fetch') {
    let url; try { url = new URL(args.url); } catch { throw new Error('Adresse web invalide.'); }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Adresse web HTTP(S) sans identifiants requise.');
  }
}

// Constraints are also advertised to the model (private refinements remain local).
export function constrainTools(definitions) {
  for (const [name, definition] of Object.entries(definitions)) {
    const props = definition.function.parameters.properties;
    for (const [key, schema] of Object.entries(props)) {
      if (schema.type === 'string') Object.assign(schema, { maxLength: 24_000, noNul: true });
      if (['path', 'pattern', 'query', 'name', 'id', 'group', 'command', 'task', 'url', 'file'].includes(key))
        Object.assign(schema, { nonblank: true, minLength: 1 });
      if (['path', 'file'].includes(key)) schema.maxLength = 4096;
      if (['name', 'id', 'group'].includes(key)) schema.maxLength = 200;
      if (key === 'query') schema.maxLength = 4000;
      if (key === 'pattern' || key === 'glob') schema.maxLength = 1000;
      if (key === 'url') schema.maxLength = 8192;
      if (key === 'task') schema.maxLength = 8000;
      if (key === 'content' || key === 'new_text') { schema.maxLength = 400_000; delete schema.noNul; }
      if (key === 'old_text') Object.assign(schema, { minLength: 1, maxLength: 400_000 });
      if (key === 'start' || key === 'end') Object.assign(schema, { minimum: 1, maximum: 10_000_000 });
      if (key === 'timeout_s') Object.assign(schema, { minimum: 5, maximum: 600 });
      if (key === 'offset') Object.assign(schema, { minimum: 0, maximum: 10_000_000 });
      if (key === 'expected_revision') Object.assign(schema, { minLength: 64, maxLength: 64 });
      if (key === 'limit') Object.assign(schema, { minimum: 1, maximum: 12_000 });
    }
    if (name === 'update_plan') {
      Object.assign(props.items, { minItems: 1, maxItems: 30 });
      Object.assign(props.items.items.properties.text, { minLength: 1, maxLength: 200, nonblank: true, noNul: true });
    }
  }
}
