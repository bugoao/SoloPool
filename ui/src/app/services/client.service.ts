import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { clientPath } from '@solo-pool/shared';
import type { ChartPoint, ClientInfo } from '@solo-pool/shared';

import { environment } from '../../environments/environment';

@Injectable({
  providedIn: 'root'
})
export class ClientService {

  constructor(
    private httpClient: HttpClient
  ) { }

  public getClientInfo(address: string): Observable<ClientInfo> {
    return this.httpClient.get<ClientInfo>(`${environment.API_URL}${clientPath(address)}`);
  }
  public getClientInfoChart(address: string): Observable<ChartPoint[]> {
    return this.httpClient.get<ChartPoint[]>(`${environment.API_URL}${clientPath(address, 'chart')}`);
  }
}
