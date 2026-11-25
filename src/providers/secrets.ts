/** Where MCP entries and agent profiles read their secrets from. Local runs read the environment; hosted runs plug in a vault. */
export interface SecretsProvider {
  /** Called once before the gateway listens. */
  load?(): Promise<void>;
  /** One secret by name, or undefined. Synchronous: values are in memory after load. */
  get(name: string): string | undefined;
}

/** Local default: the process environment, or the one it is given. */
export class EnvSecrets implements SecretsProvider {
  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {}
  get(name: string): string | undefined {
    return this.env[name];
  }
}
