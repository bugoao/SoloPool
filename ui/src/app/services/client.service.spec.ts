import { TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { ClientService } from './client.service';

describe('ClientService', () => {
  let service: ClientService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [HttpClientTestingModule] });
    service = TestBed.inject(ClientService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('requests address statistics from the same origin', () => {
    service.getClientInfo('bc1qtest').subscribe();
    const request = http.expectOne('/api/client/bc1qtest');
    expect(request.request.method).toBe('GET');
    request.flush({ workers: [] });
  });

  it('requests the address chart from the same origin', () => {
    service.getClientInfoChart('bc1qtest').subscribe();
    const request = http.expectOne('/api/client/bc1qtest/chart');
    expect(request.request.method).toBe('GET');
    request.flush([]);
  });
});
