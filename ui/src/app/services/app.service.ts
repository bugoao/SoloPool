import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { API_ROUTES, apiPath } from '@solo-pool/shared';
import type { ChartPoint, DashboardConfig, NetworkInfo, SiteInfo } from '@solo-pool/shared';

import { environment } from '../../environments/environment';

@Injectable({
    providedIn: 'root'
})
export class AppService {

    constructor(
        private httpClient: HttpClient
    ) { }

    public getConfig(): Observable<DashboardConfig> {
        return this.httpClient.get<DashboardConfig>(`${environment.API_URL}${apiPath(API_ROUTES.config)}`);
    }
    public getInfo(): Observable<SiteInfo> {
        return this.httpClient.get<SiteInfo>(`${environment.API_URL}${apiPath(API_ROUTES.info)}`);
    }
    public getNetworkInfo(): Observable<NetworkInfo> {
        return this.httpClient.get<NetworkInfo>(`${environment.API_URL}${apiPath(API_ROUTES.network)}`);
    }
    public getInfoChart(): Observable<ChartPoint[]> {
        return this.httpClient.get<ChartPoint[]>(`${environment.API_URL}${apiPath(API_ROUTES.infoChart)}`);
    }
}
