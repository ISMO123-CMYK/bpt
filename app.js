const express = require('express');
const fs = require('fs').promises;
const path = require('path');
const Model = require('./public/bpt-core');

const app = express();
const port = 3000;
const CORPUS_PATH = path.join(__dirname, 'corpus.txt');
const DICT_PATH = path.join(__dirname, 'dictionary.json');
const INDEX_PATH = path.join(__dirname, 'index.json');

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Load corpus (from CLI code)
async function loadCorpus() {
  let corpus = [];
  const sources = [];

  // Load corpus.txt if it exists
  try {
    if (await fs.access(CORPUS_PATH).then(() => true).catch(() => false)) {
      console.log(`Loading corpus from ${CORPUS_PATH}...`);
      const data = await fs.readFile(CORPUS_PATH, 'utf8');
      const corpusLines = data.split('\n').map(line => line.trim()).filter(Boolean);
      corpus = corpus.concat(corpusLines);
      sources.push(`${CORPUS_PATH} (${corpusLines.length} entries)`);
    } else {
      console.warn(`Warning: ${CORPUS_PATH} not found.`);
    }
  } catch (e) {
    console.warn(`Warning: Failed to read ${CORPUS_PATH}.`);
  }

  // Load dictionary.json if it exists
  try {
    if (await fs.access(DICT_PATH).then(() => true).catch(() => false)) {
      console.log(`Loading dictionary from ${DICT_PATH}...`);
      let dict;
      try {
        dict = JSON.parse(await fs.readFile(DICT_PATH, 'utf8'));
      } catch (e) {
        console.warn(`Warning: Failed to parse ${DICT_PATH}. Skipping.`);
        dict = {};
      }
      const dictEntries = Object.entries(dict).map(([word, definition]) => `${word}: ${definition}`);
      corpus = corpus.concat(dictEntries);
      sources.push(`${DICT_PATH} (${dictEntries.length} entries)`);
    } else {
      console.warn(`Warning: ${DICT_PATH} not found.`);
    }
  } catch (e) {
    console.warn(`Warning: Failed to read ${DICT_PATH}.`);
  }

  // Load index.json if it exists
  try {
    if (await fs.access(INDEX_PATH).then(() => true).catch(() => false)) {
      console.log(`Loading web crawl data from ${INDEX_PATH}...`);
      let indexData;
      try {
        indexData = JSON.parse(await fs.readFile(INDEX_PATH, 'utf8'));
      } catch (e) {
        console.warn(`Warning: Failed to parse ${INDEX_PATH}. Skipping.`);
        indexData = [];
      }
      const indexEntries = indexData
        .filter(entry => entry && typeof entry === 'object' && entry.content && entry.content.length > 100)
        .map(entry => {
          const parts = [];
          if (entry.content) parts.push(entry.content);
          if (entry.description) parts.push(entry.description);
          if (entry.title) parts.push(entry.title);
          return parts.join(' ').trim();
        })
        .filter(Boolean);
      corpus = corpus.concat(indexEntries);
      sources.push(`${INDEX_PATH} (${indexEntries.length} entries)`);
    } else {
      console.warn(`Warning: ${INDEX_PATH} not found.`);
    }
  } catch (e) {
    console.warn(`Warning: Failed to read ${INDEX_PATH}.`);
  }

  if (corpus.length === 0) {
    console.error(`No data loaded. Please ensure at least one of ${CORPUS_PATH}, ${DICT_PATH}, or ${INDEX_PATH} exists.`);
    process.exit(1);
  }

  return { corpus, source: sources.join(', ') };
}

// Initialize BPT
let bot;
async function initializeBPT() {
  const { corpus, source } = await loadCorpus();
  bot = new Model();
  console.log(`Building index from ${source} (this may take a sec)...`);
  const buildResult = bot.build(corpus);
  console.log(`BPT ready — ${buildResult.docsCount} docs loaded, ${buildResult.vocabSize} unique tokens.`);
}
initializeBPT();

// POST route to add a new fact to the corpus
app.post('/api/corpus', async (req, res) => {
  const { fact } = req.body;
  if (!fact || typeof fact !== 'string' || fact.trim().length === 0) {
    return res.status(400).json({ error: 'Invalid fact: must be a non-empty string' });
  }
  try {
    await fs.appendFile(CORPUS_PATH, `\n${fact.trim()}\n`);
    res.status(200).json({ message: `Added to corpus: ${fact}` });
  } catch (error) {
    console.error('Error appending to corpus:', error);
    res.status(500).json({ error: 'Failed to add fact to corpus' });
  }
});

// POST route to query the BPT model
app.post('/api/query', async (req, res) => {
  const { query } = req.body;
  if (!query || typeof query !== 'string' || query.trim().length === 0) {
    return res.status(400).json({ error: 'Invalid query: must be a non-empty string' });
  }
  try {
    const out = bot.generateReply(query.trim());
    res.status(200).json({ reply: out.reply, source: out.source });
  } catch (error) {
    console.error('Error processing query:', error);
    res.status(500).json({ error: 'Failed to process query' });
  }
});

app.listen(port, () => {
  console.log(`Server running at http://localhost:${port}`);
});