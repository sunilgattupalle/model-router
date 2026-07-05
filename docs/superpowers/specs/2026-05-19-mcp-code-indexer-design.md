# MCP Code Indexer — Design Spec

**Date:** 2026-05-19  
**Status:** Draft  

## Overview

A standalone MCP server that indexes codebases across TypeScript, Python, Java, and Go — extracting symbols, building call graphs, and generating embeddings — so LLMs can navigate and query code with minimal token overhead.

Inspired by Clean MCP's approach: compact output format, on-demand source expansion, and a separation between structured symbol data and semantic vector search.

---

## Goals

- Index any repo in 4 languages (TS, Python, Java, Go) with a single command
- Support both keyword (exact) and semantic (embedding) search
- Expose 5 MCP tools to Claude and other LLM clients
- Store all index data locally in `~/.mcp-indexer/`
- Be extensible: parser and embedding layers are swappable without touching the MCP or storage layers

## Non-Goals (v1)

- Auto-indexing on file change or git commit (manual only in v1)
- Cross-repo search (each repo is searched independently)
- Data flow / taint analysis (CPG-level analysis)
- Local embedding models (OpenAI only in v1)

---

## Architecture

```
repo directory
      ↓
  index_repo command
      ↓
  FileScanner — walks directory, filters by language
      ↓
  LanguageParser (interface) — ctags-based in v1
      ↓ extracts: name, type, file, line, signature
  CallGraphBuilder — cross-references symbols to build caller/callee edges
      ↓
  EmbeddingProvider (interface) — OpenAI text-embedding-3-small in v1
      ↓
  ┌─────────────────┬──────────────────────┐
  │    SQLite        │      LanceDB          │
  │  symbols table   │  vectors + metadata   │
  │  files table     │  (semantic search)    │
  │  call_edges table│                       │
  └─────────────────┴──────────────────────┘
      stored in ~/.mcp-indexer/<repo-name>/
      ↓
  MCP Server (TypeScript, stdio transport)
```

---

## Extensibility Interfaces

### LanguageParser
```typescript
interface LanguageParser {
  supportedExtensions: string[]
  extract(filePath: string, source: string): Symbol[]
}
```
- **v1:** `CtagsParser` — shells out to `universal-ctags`, parses output
- **v2+:** `TreeSitterParser` — per-language grammar, richer AST extraction

### EmbeddingProvider
```typescript
interface EmbeddingProvider {
  embed(texts: string[]): Promise<number[][]>
  dimensions: number
}
```
- **v1:** `OpenAIEmbedder` — `text-embedding-3-small`, 1536 dimensions
- **v2+:** `LocalEmbedder` — Ollama / nomic-embed, no API cost

---

## Data Model

### SQLite — `~/.mcp-indexer/<repo>/index.db`

**symbols**
| column | type | notes |
|---|---|---|
| id | TEXT PK | sha of file+name+line |
| name | TEXT | symbol name |
| kind | TEXT | function, class, interface, method, type, variable |
| language | TEXT | ts, python, java, go |
| file | TEXT | relative path |
| line | INTEGER | start line |
| signature | TEXT | compact one-line representation |
| source_snippet | TEXT | up to 10 lines of context |

**files**
| column | type | notes |
|---|---|---|
| path | TEXT PK | relative path |
| language | TEXT | |
| last_indexed | INTEGER | unix timestamp |
| symbol_count | INTEGER | |

**call_edges**
| column | type | notes |
|---|---|---|
| caller_id | TEXT FK | |
| callee_id | TEXT FK | |
| file | TEXT | file where call occurs |
| line | INTEGER | |

### LanceDB — `~/.mcp-indexer/<repo>/vectors/`

One table `symbol_vectors`:
- `id` (TEXT) — matches symbols.id
- `name`, `file`, `kind`, `signature` — denormalized for result display
- `vector` (FLOAT32[1536]) — OpenAI embedding of `"<kind> <name>: <signature>"`

---

## MCP Tools

### `index_repo`
Index or re-index a repository.
```
input:  { path: string, name?: string }
output: { name, language_counts, symbol_count, duration_ms }
```

### `search_code`
Hybrid search: keyword match + semantic similarity, merged and ranked.
```
input:  { repo: string, query: string, limit?: number }
output: compact TOON-format list of matches with file, line, relationships
```

### `get_file_tree`
Directory structure of an indexed repo.
```
input:  { repo: string }
output: tree string (like `ls -R` but clean)
```

### `get_source`
Read a file or line range from an indexed repo.
```
input:  { repo: string, file: string, start_line?: number, end_line?: number }
output: source with line numbers
```

### `expand_result`
Get full source for a symbol returned by search_code.
```
input:  { repo: string, symbol_id: string }
output: full source snippet, file, callers, callees
```

### `list_repos`
List all indexed repositories with status and stats.
```
input:  {}
output: [{ name, path, symbol_count, languages, last_indexed }]
```

---

## Output Format (TOON-style)

Search results return compact output by default — signature + location + relationship hints only. Full source is returned only via `expand_result`. This is the primary token savings mechanism.

**Example search result:**
```
━━━ #1 BEST MATCH (Strong · 97%) ━━━━━━━━━━━━━━━━━━━━━━━━
📄 src/router.ts:47 — function route(prompt: string): RoutingDecision

CALLS → matchesRule (src/router.ts:70), loadConfig (src/router.ts:35)
CALLED BY ← hook.ts:22
→ expand_result(symbol_id="abc123") to read full source
```

---

## Project Structure

```
mcp-code-indexer/
├── src/
│   ├── server.ts          # MCP server entry point
│   ├── indexer.ts         # orchestrates indexing pipeline
│   ├── scanner.ts         # file discovery, language detection
│   ├── parsers/
│   │   ├── base.ts        # LanguageParser interface
│   │   ├── ctags.ts       # CtagsParser implementation
│   │   └── index.ts       # parser registry by extension
│   ├── embeddings/
│   │   ├── base.ts        # EmbeddingProvider interface
│   │   └── openai.ts      # OpenAIEmbedder implementation
│   ├── storage/
│   │   ├── sqlite.ts      # symbol graph, call edges
│   │   └── lancedb.ts     # vector index
│   ├── search.ts          # hybrid search (keyword + semantic)
│   ├── tools/             # one file per MCP tool
│   │   ├── index-repo.ts
│   │   ├── search-code.ts
│   │   ├── get-file-tree.ts
│   │   ├── get-source.ts
│   │   ├── expand-result.ts
│   │   └── list-repos.ts
│   └── format.ts          # TOON output formatter
├── package.json
├── tsconfig.json
└── README.md
```

---

## Tech Stack

| concern | choice | reason |
|---|---|---|
| Language | TypeScript | consistent with your stack |
| MCP transport | stdio | standard for local MCP servers |
| Symbol extraction | universal-ctags | supports TS/Python/Java/Go, no bindings |
| Vector store | LanceDB (`@lancedb/lancedb`) | TS-native, metadata + vectors together |
| Relational store | SQLite (`better-sqlite3`) | proven, no server, single file |
| Embeddings | OpenAI `text-embedding-3-small` | fast, cheap, user provides key |
| Testing | Vitest | consistent with model-router |

**System dependency:** `universal-ctags` must be installed (`brew install universal-ctags`)

---

## Configuration

`~/.mcp-indexer/config.json`
```json
{
  "openai_api_key": "sk-...",
  "index_dir": "~/.mcp-indexer",
  "ignored_dirs": ["node_modules", ".git", "dist", "build", "target", "__pycache__"],
  "max_file_size_kb": 500
}
```

---

## Success Criteria (v1)

- [ ] `index_repo` indexes a TypeScript repo and produces correct symbols
- [ ] `index_repo` works for Python, Java, Go repos
- [ ] `search_code` returns relevant results for semantic queries
- [ ] `search_code` returns relevant results for exact symbol name queries
- [ ] `expand_result` returns full source with caller/callee relationships
- [ ] Token output is measurably smaller than returning raw source (target: >70% savings)
- [ ] Works as a registered MCP server in Claude Code

---

## Future Work (v2+)

- tree-sitter parser for richer language-specific extraction
- Incremental re-indexing (only re-index changed files via git diff)
- Local embedding model support (Ollama)
- Cross-repo search
- File watcher for automatic re-indexing
