import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { ActivatedRoute } from '@angular/router';
import { of, Subject } from 'rxjs';
import type { ClientInfo, WorkerSummary } from '@solo-pool/shared';
import { AppModule } from '../../app.module';
import { AppService } from '../../services/app.service';
import { ClientService } from '../../services/client.service';
import { DashboardComponent } from './dashboard.component';

describe('DashboardComponent', () => {
  let fixture: ComponentFixture<DashboardComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AppModule, HttpClientTestingModule],
      providers: [{
        provide: ActivatedRoute,
        useValue: { snapshot: { params: { address: 'bc1qtest', workerName: 'worker', workerId: 'session' } } }
      }]
    }).compileComponents();
    fixture = TestBed.createComponent(DashboardComponent);
    fixture.detectChanges();
  });

  it('should render while statistics are loading', () => {
    expect(fixture.componentInstance).toBeTruthy();
    expect(fixture.nativeElement.textContent).toBeDefined();
  });

  it('shares the worker request across views and cancels pending requests when the dashboard closes', () => {
    const http = TestBed.inject(HttpTestingController);
    const client = http.expectOne('/api/client/bc1qtest');
    const network = http.expectOne('/api/network');
    const chart = http.expectOne('/api/client/bc1qtest/chart');
    client.flush({ workersCount: 2, workers: [
      { name: 'rack', sessionId: 'a', hashRate: 1.9, bestDifficulty: '8', startTime: '2026-01-01T00:00:00Z' },
      { name: 'rack', sessionId: 'b', hashRate: 2.9, bestDifficulty: '5', startTime: '2026-01-01T00:00:00Z' }
    ] });
    fixture.detectChanges();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('2 Sessions');
    expect(fixture.componentInstance.workerGroups.get('rack')).toEqual({
      sessionCount: 2, totalHashRate: 3, bestDifficulty: 8
    });
    http.expectNone('/api/client/bc1qtest');
    http.expectNone('/api/network');
    http.expectNone('/api/client/bc1qtest/chart');
    fixture.destroy();
    expect(network.cancelled).toBeTrue();
    expect(chart.cancelled).toBeTrue();
    http.verify();
  });
});

describe('DashboardComponent worker summaries', () => {
  it('aggregates once per response, preserving rounding, invalid numbers and arbitrary worker names', () => {
    const responses = new Subject<ClientInfo>();
    const clientService = {
      getClientInfo: jasmine.createSpy('getClientInfo').and.returnValue(responses),
      getClientInfoChart: () => of([])
    };
    const component = new DashboardComponent(
      clientService as unknown as ClientService,
      { snapshot: { params: { address: 'bc1qtest' } } } as unknown as ActivatedRoute,
      { getNetworkInfo: () => of({}) } as unknown as AppService
    );
    const firstView = component.clientInfo$.subscribe();
    const secondView = component.clientInfo$.subscribe();
    let rateReads = 0;
    let difficultyReads = 0;
    const worker = (name: string, hashRate: number, bestDifficulty: string): WorkerSummary => ({
      name, sessionId: 'session', startTime: '2026-01-01T00:00:00Z',
      get hashRate() { rateReads++; return hashRate; },
      get bestDifficulty() { difficultyReads++; return bestDifficulty; }
    });
    const workers = [worker('rack', 1.9, '5'), worker('rack', 2.9, 'NaN'), worker('rack', -0.1, '4'),
      worker('__proto__', 6.1, '8'), worker('invalid', NaN, '-2')];
    responses.next({ workersCount: workers.length, workers });

    expect(clientService.getClientInfo).toHaveBeenCalledTimes(1);
    expect(rateReads).toBe(workers.length);
    expect(difficultyReads).toBe(workers.length);
    expect(component.workerGroups.get('rack')).toEqual({ sessionCount: 3, totalHashRate: 2, bestDifficulty: 5 });
    expect(component.workerGroups.get('__proto__')).toEqual({ sessionCount: 1, totalHashRate: 6, bestDifficulty: 8 });
    expect(component.workerGroups.get('invalid')!.totalHashRate).toBeNaN();
    expect(component.workerGroups.get('invalid')!.bestDifficulty).toBe(0);
    const initialGroups = component.workerGroups;

    responses.next({ workersCount: 1, workers: [worker('updated', 4.9, '12')] });
    expect(component.workerGroups).not.toBe(initialGroups);
    expect(component.workerGroups.size).toBe(1);
    expect(component.workerGroups.get('updated')).toEqual({ sessionCount: 1, totalHashRate: 4, bestDifficulty: 12 });
    firstView.unsubscribe();
    secondView.unsubscribe();
    expect(responses.observed).toBeFalse();
  });
});
