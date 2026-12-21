const { parentPort } = require('node:worker_threads');

let database;
let replace;
let find;
let revision = -1;
let documentCount = 0;

try {
  const { DatabaseSync } = require('node:sqlite');
  database = new DatabaseSync(':memory:');
  database.exec('CREATE VIRTUAL TABLE films USING fts5(titles, evidence)');
  replace = database.prepare('INSERT INTO films(rowid, titles, evidence) VALUES (?, ?, ?)');
  find = database.prepare('SELECT rowid FROM films WHERE films MATCH ? LIMIT ?');
} catch {
  database = undefined;
}

function rebuild(documents, nextRevision) {
  database.exec('BEGIN');
  try {
    database.exec('DELETE FROM films');
    for (const [index, [titles, evidence]] of documents.entries()) {
      if (typeof titles !== 'string' || typeof evidence !== 'string') throw Error('Invalid search document');
      replace.run(index, titles, evidence);
    }
    database.exec('COMMIT');
    revision = nextRevision;
    documentCount = documents.length;
    return true;
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

function phrase(text) {
  return '"' + text.replaceAll('"', '""') + '"';
}

function candidates({ titles, concepts }) {
  const groups = titles.filter(Boolean).map(title => 'titles : ' + phrase(title) + '*');
  if (concepts.length) {
    const terms = concepts.map(group => '(' + group.map(phrase).join(' OR ') + ')');
    groups.push('evidence : (' + terms.join(' AND ') + ')');
  }
  if (!groups.length) return null;
  // An ID list covering much of the library costs more to transfer and filter than a local scan.
  const limit = Math.max(32, Math.ceil(documentCount / 2));
  const rows = find.all(groups.join(' OR '), limit);
  return rows.length < limit ? rows.map(({ rowid }) => rowid) : null;
}

parentPort.on('message', ({ id, action, data, targetRevision }) => {
  let result = null;
  try {
    if (database && action === 'rebuild') result = rebuild(data, targetRevision);
    if (database && action === 'candidates' && revision === targetRevision) result = candidates(data);
  } catch {
    // The renderer can still use its authoritative query function.
  }
  parentPort.postMessage({ id, result });
});
