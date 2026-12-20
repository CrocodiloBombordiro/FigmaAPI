export type FigmaGatewayErrorKind =
  | 'unauthorized'
  | 'forbidden'
  | 'not-found'
  | 'rate-limit'
  | 'timeout'
  | 'network'
  | 'invalid-response'
  | 'unknown';

export class FigmaGatewayError extends Error {
  public readonly kind: FigmaGatewayErrorKind;
  public readonly status?: number | undefined;

  constructor(message: string, kind: FigmaGatewayErrorKind, status?: number) {
    super(message);
    this.name = 'FigmaGatewayError';
    this.kind = kind;
    this.status = status;
  }
}

// Согласовано с задачей Артёма (source.ts)
export type FigmaTreeTarget =
  | { type: 'file'; fileKey: string; nodeId?: string; token: string }
  | { type: 'library'; libraryKey: string; token: string };

export interface FigmaNodeData {
  id: string;
  name: string;
  type: string;
  children?: FigmaNodeData[];
  [key: string]: unknown;
}

export interface DesignTreeDto {
  name: string;
  document: FigmaNodeData;
}

export interface FigmaTreeGateway {
  load(target: FigmaTreeTarget): Promise<LoadedDesignTreeDto>;
}

export interface ResolvedFigmaSourceDto {
  readonly fileKey: string;
  readonly nodeId?: string;
}

export interface LoadedDesignTreeDto extends DesignTreeDto {
  readonly version: string;
  readonly source: ResolvedFigmaSourceDto;
}
