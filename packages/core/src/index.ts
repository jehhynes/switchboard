// The source-plugin contract, which a source plugin in another repository imports from this entry, with the model and the icon, settings
// field and done reason types it names.
export * from '@switchboard/domain/contract/source';
export * from '@switchboard/domain/model';
export type { SourceIcon, ThemeColor } from '@switchboard/shared/routes/listHeaderRoutes';
export type { Field } from '@switchboard/shared/settings/field';
export type { DoneReason } from '@switchboard/shared/list/marks';
