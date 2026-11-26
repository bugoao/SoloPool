import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { clientPath } from '@solo-pool/shared';
import type { WorkerGroupInfo, WorkerInfo } from '@solo-pool/shared';

import { environment } from '../../environments/environment';


@Injectable({
  providedIn: 'root'
})
export class WorkerService {

  constructor(
    private httpClient: HttpClient
  ) { }

  public getGroupWorkerInfo(address: string, workerName: string): Observable<WorkerGroupInfo> {
    return this.httpClient.get<WorkerGroupInfo>(`${environment.API_URL}${clientPath(address, workerName)}`);
  }
  public getWorkerInfo(address: string, workerName: string, workerId: string): Observable<WorkerInfo> {
    return this.httpClient.get<WorkerInfo>(`${environment.API_URL}${clientPath(address, workerName, workerId)}`);
  }
}
