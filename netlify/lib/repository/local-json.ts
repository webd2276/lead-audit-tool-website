import fs from 'node:fs/promises';
import path from 'node:path';
import { logger } from '../logger';
import { emptyRepositoryData, MemoryRepository, type RepositoryData } from './memory';

/**
 * Local development repository backed by a JSON file. It is NEVER used in hosted production:
 * getDatabaseSelection() refuses the local provider on Netlify/Lambda.
 */
export class LocalJsonRepository extends MemoryRepository {
  readonly provider = 'local_json' as const;
  private readonly filePath: string;
  private loaded = false;
  private loadPromise: Promise<void> | null = null;

  constructor(filePath?: string) {
    super();
    this.filePath = path.resolve(process.cwd(), filePath || process.env.LOCAL_DATA_FILE || '.data/local-db.json');
  }

  protected override async ready(): Promise<void> {
    if (this.loaded) return;
    if (!this.loadPromise) this.loadPromise = this.load();
    await this.loadPromise;
  }

  private async load(): Promise<void> {
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<RepositoryData>;
      this.data = {
        ...emptyRepositoryData(),
        ...parsed,
        settings: parsed.settings && typeof parsed.settings === 'object' ? parsed.settings : {},
      };
      if (!Array.isArray(this.data.leads)) this.data.leads = [];
      if (!Array.isArray(this.data.audits)) this.data.audits = [];
      if (!Array.isArray(this.data.emails)) this.data.emails = [];
      if (!Array.isArray(this.data.activities)) this.data.activities = [];
      if (!Array.isArray(this.data.suppression)) this.data.suppression = [];
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        this.data = emptyRepositoryData();
      } else {
        logger.error('Failed to load local JSON repository', { filePath: this.filePath, error });
        throw new Error('Local data file could not be read. Check .data/local-db.json or remove it to start fresh.');
      }
    }
    this.loaded = true;
  }

  protected override async persist(): Promise<void> {
    const directory = path.dirname(this.filePath);
    await fs.mkdir(directory, { recursive: true });
    const tempPath = `${this.filePath}.${process.pid}.tmp`;
    await fs.writeFile(tempPath, JSON.stringify(this.data, null, 2), 'utf8');
    try {
      await fs.rename(tempPath, this.filePath);
    } catch {
      // Windows can reject an atomic rename over an existing file in some environments.
      await fs.rm(this.filePath, { force: true });
      await fs.rename(tempPath, this.filePath);
    }
  }
}
