// Stand-in for @supabase/supabase-js inside Edge Functions under test.
// Every call is written to sim.log and answered by sim.backend:
//   backend.rpc[name](args, who)      → data   (throw dbError() for a database error)
//   backend.table[name](query, who)   → data
//   backend.auth[method](args, who)   → data   (throw authError() to refuse)
// "who" is 'service' (the server's own key), 'caller' (the app's login) or 'anon'.

export function dbError(message, code = 'P0001') {
  return Object.assign(new Error(message), { code });
}
export const authError = dbError;

function whoIs(key, opts) {
  if (key === 'service-key') return 'service';
  return opts?.global?.headers?.Authorization ? 'caller' : 'anon';
}

async function run(entry, handler, args) {
  globalThis.__sim.log.push(entry);
  if (!handler) {
    // A test that forgot to script something must fail loudly, not pass by luck.
    throw new Error(`sim: nothing scripted for ${entry.kind} ${entry.name} (as ${entry.who})`);
  }
  try {
    return { data: await handler(...args), error: null };
  } catch (e) {
    if (e.code === undefined) throw e;
    return { data: null, error: { code: e.code, message: e.message } };
  }
}

export function createClient(_url, key, opts) {
  const who = whoIs(key, opts);
  const backend = () => globalThis.__sim.backend;

  const rpc = (name, args = {}) =>
    run({ kind: 'rpc', name, args, who }, backend().rpc?.[name], [args, who]);

  const from = (table) => {
    const query = { table, filters: [], single: false };
    const chain = {
      select: (columns) => ((query.select = columns), chain),
      update: (values) => ((query.update = values), chain),
      delete: () => ((query.delete = true), chain),
      eq: (column, value) => (query.filters.push(['eq', column, value]), chain),
      in: (column, values) => (query.filters.push(['in', column, values]), chain),
      limit: (n) => ((query.limit = n), chain),
      single: () => ((query.single = true), chain),
      maybeSingle: () => ((query.single = true), chain),
      then: (ok, bad) =>
        run({ kind: 'table', name: table, query, who }, backend().table?.[table], [query, who]).then(ok, bad),
    };
    return chain;
  };

  const auth = (method, path) => async (args) => {
    const r = await run({ kind: 'auth', name: method, args, who }, backend().auth?.[method], [args, who]);
    if (r.error) return { data: path(null), error: r.error };
    return { data: path(r.data), error: null };
  };

  return {
    rpc,
    from,
    auth: {
      signInWithPassword: auth('signInWithPassword', (d) => ({ session: d?.session ?? null })),
      verifyOtp: auth('verifyOtp', (d) => ({ session: d?.session ?? null })),
      getUser: auth('getUser', (d) => ({ user: d?.user ?? null })),
      admin: {
        getUserById: auth('getUserById', (d) => ({ user: d?.user ?? null })),
        generateLink: auth('generateLink', (d) => d),
        createUser: auth('createUser', (d) => ({ user: d?.user ?? null })),
        deleteUser: auth('deleteUser', (d) => d),
      },
    },
  };
}
