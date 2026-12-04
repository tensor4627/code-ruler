export interface HygieneFinding {
  readonly file: string
  readonly line: number
  readonly code: string
  readonly description: string
}

export interface HygieneScanReport {
  readonly scannedSourceFiles: number
  readonly scannedArchiveEntries: number
  readonly findings: HygieneFinding[]
  readonly clean: boolean
}

export function scanContentForHygiene(relPath: string, text: string): HygieneFinding[]
export function scanArchiveEntries(entryPaths: readonly string[]): HygieneFinding[]
export function runHygieneScan(options?: { readonly repoRoot?: string; readonly tgzPath?: string }): HygieneScanReport
