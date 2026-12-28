import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';

class MockRange {
  private readonly sheet: MockSheet;
  private readonly row: number;
  private readonly col: number;
  private readonly numRows: number;
  private readonly numCols: number;

  constructor(
    sheet: MockSheet,
    row: number,
    col: number,
    numRows: number,
    numCols: number
  ) {
    this.sheet = sheet;
    this.row = row;
    this.col = col;
    this.numRows = numRows;
    this.numCols = numCols;
  }

  getValues(): unknown[][] {
    const out: unknown[][] = [];
    for (let r = 0; r < this.numRows; r++) {
      const rowIdx = this.row - 1 + r;
      const srcRow = this.sheet.rows[rowIdx] ?? [];
      const line: unknown[] = [];
      for (let c = 0; c < this.numCols; c++) {
        const val = srcRow[this.col - 1 + c];
        line.push(val === undefined ? '' : val);
      }
      out.push(line);
    }
    return out;
  }

  setValues(values: unknown[][]): void {
    for (let r = 0; r < this.numRows; r++) {
      const rowIdx = this.row - 1 + r;
      while (this.sheet.rows.length <= rowIdx) {
        this.sheet.rows.push([]);
      }
      const line = values[r] ?? [];
      for (let c = 0; c < this.numCols; c++) {
        this.sheet.rows[rowIdx][this.col - 1 + c] = line[c];
      }
    }
  }

  setNumberFormats(_formats: string[][]): void {
    // Tracked no-op in mock
  }
}

export class MockSheet {
  readonly name: string;
  rows: unknown[][] = [];
  frozenRows = 0;

  constructor(name: string) {
    this.name = name;
  }

  getLastRow(): number {
    for (let i = this.rows.length - 1; i >= 0; i--) {
      if (this.rows[i] && this.rows[i].some((v) => v !== '' && v !== undefined)) {
        return i + 1;
      }
    }
    return 0;
  }

  getRange(
    row: number,
    col: number,
    numRows = 1,
    numCols = 1
  ): MockRange {
    return new MockRange(this, row, col, numRows, numCols);
  }

  setFrozenRows(count: number): void {
    this.frozenRows = count;
  }

  deleteRow(rowIndex: number): void {
    this.rows.splice(rowIndex - 1, 1);
  }
}

export class MockSpreadsheet {
  private readonly id: string;
  private readonly sheets = new Map<string, MockSheet>();

  constructor(id = 'mock-sheet-vasudev-001') {
    this.id = id;
  }

  getId(): string {
    return this.id;
  }

  getSheetByName(name: string): MockSheet | null {
    return this.sheets.get(name) ?? null;
  }

  insertSheet(name: string): MockSheet {
    const s = new MockSheet(name);
    this.sheets.set(name, s);
    return s;
  }
}

export interface GasVmContext {
  spreadsheet: MockSpreadsheet;
  properties: Map<string, string>;
  cache: Map<string, { value: string; expiresAt: number }>;
  setupDatabase: (
    ssId?: string,
    staffPass?: string,
    tvPass?: string
  ) => Record<string, unknown>;
  setClinicPasscodes: (staffPass?: string, tvPass?: string) => unknown;
  doGet: (e: { parameter: Record<string, string> }) => { getContent: () => string };
  doPost: (e: { postData: { contents: string; type: string } }) => {
    getContent: () => string;
  };
  createFetchAdapter: () => (
    input: RequestInfo | URL,
    init?: RequestInit
  ) => Promise<Response>;
}

export function createGasHarness(): GasVmContext {
  const spreadsheet = new MockSpreadsheet();
  const properties = new Map<string, string>();
  const cache = new Map<string, { value: string; expiresAt: number }>();
  let locked = false;

  const gasGlobals = {
    SpreadsheetApp: {
      openById: (id: string) => {
        if (id !== spreadsheet.getId()) {
          throw new Error(`Spreadsheet not found: ${id}`);
        }
        return spreadsheet;
      },
      getActiveSpreadsheet: () => spreadsheet,
      flush: () => {},
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k: string) => properties.get(k) ?? null,
        setProperty: (k: string, v: string) => {
          properties.set(k, String(v));
        },
        setProperties: (obj: Record<string, string>) => {
          for (const [k, v] of Object.entries(obj)) {
            properties.set(k, String(v));
          }
        },
      }),
    },
    CacheService: {
      getScriptCache: () => ({
        get: (k: string) => {
          const entry = cache.get(k);
          if (!entry) return null;
          if (Date.now() > entry.expiresAt) {
            cache.delete(k);
            return null;
          }
          return entry.value;
        },
        put: (k: string, v: string, ttlSec = 600) => {
          cache.set(k, {
            value: String(v),
            expiresAt: Date.now() + ttlSec * 1000,
          });
        },
        remove: (k: string) => {
          cache.delete(k);
        },
      }),
    },
    LockService: {
      getScriptLock: () => ({
        waitLock: (_ms: number) => {
          if (locked) {
            throw new Error('Could not obtain lock');
          }
          locked = true;
        },
        releaseLock: () => {
          locked = false;
        },
      }),
    },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'SHA_256' },
      Charset: { UTF_8: 'utf8' },
      getUuid: () => crypto.randomUUID(),
      computeDigest: (_alg: string, input: string) => {
        return Array.from(crypto.createHash('sha256').update(input, 'utf8').digest());
      },
      computeHmacSha256Signature: (value: string, key: string) => {
        return Array.from(
          crypto.createHmac('sha256', key).update(value, 'utf8').digest()
        );
      },
      base64EncodeWebSafe: (data: string | number[]) => {
        const buf = Array.isArray(data)
          ? Buffer.from(data.map((b) => b & 0xff))
          : Buffer.from(data, 'utf8');
        return buf
          .toString('base64')
          .replace(/\+/g, '-')
          .replace(/\//g, '_');
      },
      base64Decode: (b64: string) => {
        return Array.from(Buffer.from(b64, 'base64'));
      },
      newBlob: (bytes: number[]) => ({
        getDataAsString: (_charset?: string) =>
          Buffer.from(bytes.map((b) => b & 0xff)).toString('utf8'),
      }),
      formatDate: (date: Date, tz: string, fmt: string) => {
        if (fmt === 'yyyy-MM-dd') {
          const parts = new Intl.DateTimeFormat('en-CA', {
            timeZone: tz || 'Asia/Kolkata',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
          }).format(date);
          return parts;
        }
        return date.toISOString();
      },
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (txt: string) => ({
        setMimeType: () => ({
          getContent: () => txt,
        }),
        getContent: () => txt,
      }),
    },
    Logger: {
      log: () => {},
    },
    Date,
    Math,
    JSON,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Error,
    isNaN,
  };

  const codePath = path.resolve(__dirname, '../../apps-script/Code.gs');
  const code = fs.readFileSync(codePath, 'utf8');
  const context = vm.createContext(gasGlobals);
  vm.runInContext(code, context, { filename: 'Code.gs' });

  const doGet = context.doGet as GasVmContext['doGet'];
  const doPost = context.doPost as GasVmContext['doPost'];

  function createFetchAdapter() {
    return async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : input.toString();
      const method = (init?.method || 'GET').toUpperCase();
      let payloadText = '';
      if (method === 'GET') {
        const parsedUrl = new URL(urlStr);
        const parameter: Record<string, string> = {};
        parsedUrl.searchParams.forEach((v, k) => {
          parameter[k] = v;
        });
        payloadText = doGet({ parameter }).getContent();
      } else {
        payloadText = doPost({
          postData: {
            contents: String(init?.body || ''),
            type: 'text/plain',
          },
        }).getContent();
      }
      return new Response(payloadText, {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };
  }

  return {
    spreadsheet,
    properties,
    cache,
    setupDatabase: context.setupDatabase as GasVmContext['setupDatabase'],
    setClinicPasscodes: context.setClinicPasscodes as GasVmContext['setClinicPasscodes'],
    doGet,
    doPost,
    createFetchAdapter,
  };
}
