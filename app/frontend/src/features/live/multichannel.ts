export const platformLabels: Record<string, string> = {TAOBAO:'淘宝', JD:'京东', DOUYIN:'抖音电商', SELF:'自营商城'};
export interface Store {id:number;name:string;platform_code:string;entry_code:string;active:boolean;external_account_id:string|null;data_source:string}
export function matchesScope(row: {storeId?:number;platformCode?:string}, platform:string, store:string) {
  return (!platform || row.platformCode===platform) && (!store || row.storeId===Number(store));
}
