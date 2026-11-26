import { TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { WorkerService } from './worker.service';

describe('WorkerService', () => {
  let service: WorkerService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [HttpClientTestingModule] });
    service = TestBed.inject(WorkerService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('escapes worker names as a single URL segment', () => {
    service.getGroupWorkerInfo('bc1qtest', 'rack/a?x=1').subscribe();
    const request = http.expectOne('/api/client/bc1qtest/rack%2Fa%3Fx%3D1');
    expect(request.request.method).toBe('GET');
    request.flush({});
  });

  it('escapes session names as a single URL segment', () => {
    service.getWorkerInfo('bc1qtest', 'worker', 'session/#').subscribe();
    const request = http.expectOne('/api/client/bc1qtest/worker/session%2F%23');
    expect(request.request.method).toBe('GET');
    request.flush({});
  });
});
