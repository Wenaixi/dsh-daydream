import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { Capability, Options } from './options.ts'
import type { SearchWorkers } from './search-worker.ts'

export interface ToolEnv {
  ctx: Context
  original: ToolDefinition
  options: Options
  searchBinary?: string
  searchWorkers?: SearchWorkers
  allowed(capability: Capability, exec: ToolRunContext): boolean
  preview?(path: string, line: number, exec: ToolRunContext): Promise<boolean>
  invoke(args: unknown, exec: ToolRunContext, direct?: {path:string;command:string}): Promise<unknown>
  save(exec: ToolRunContext, text: string): string | undefined
  load(exec: ToolRunContext, ref: string): Promise<string | undefined> | string | undefined
}

export type ToolFactory = (env: ToolEnv) => ToolDefinition
