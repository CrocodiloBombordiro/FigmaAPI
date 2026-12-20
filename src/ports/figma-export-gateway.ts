import type { FigmaGatewayErrorKind } from './figma-gateway.js';

export interface ExportRequestDto {
  readonly sourceFileKey: string;
  readonly version?: string;
  readonly nodeIds: readonly string[];
  readonly token: string;
  readonly signal?: AbortSignal;
}

export interface SvgExportSuccessDto {
  readonly status: 'success';
  readonly nodeId: string;
  readonly svg: string;
  readonly hash: string;
}

export interface SvgExportErrorDto {
  readonly status: 'error';
  readonly nodeId: string;
  readonly kind: FigmaGatewayErrorKind;
  readonly message: string;
}

export type SvgExportResultDto = SvgExportSuccessDto | SvgExportErrorDto;

export interface ExportBatchResultDto {
  readonly sourceFileKey: string;
  readonly results: readonly SvgExportResultDto[];
}

export interface FigmaExportGateway {
  export(request: ExportRequestDto): Promise<ExportBatchResultDto>;
}
