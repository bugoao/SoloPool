import { Component } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { combineLatest, map, Observable, shareReplay, tap } from 'rxjs';
import type { ClientInfo, NetworkInfo } from '@solo-pool/shared';

import { HashSuffixPipe } from '../../pipes/hash-suffix.pipe';
import { AppService } from '../../services/app.service';
import { ClientService } from '../../services/client.service';
import { AverageTimeToBlockPipe } from 'src/app/pipes/average-time-to-block.pipe';

interface WorkerGroupSummary {
  sessionCount: number;
  totalHashRate: number;
  bestDifficulty: number;
}


@Component({
  standalone: false,
  selector: 'app-dashboard',
  templateUrl: './dashboard.component.html',
  styleUrls: ['./dashboard.component.scss']
})
export class DashboardComponent {

  public address: string;

  public clientInfo$: Observable<ClientInfo>;
  public chartData$: Observable<any>;

  public chartOptions: any;

  public networkInfo$: Observable<NetworkInfo>;
  private networkInfo!: NetworkInfo;

  public expandedRows$: Observable<Record<string, boolean>>;
  public workerGroups = new Map<string, WorkerGroupSummary>();



  constructor(
    private clientService: ClientService,
    private route: ActivatedRoute,
    private appService: AppService
  ) {

    this.networkInfo$ = this.appService.getNetworkInfo().pipe(
      shareReplay({ refCount: true, bufferSize: 1 })
    );

    this.address = this.route.snapshot.params['address'];
    this.clientInfo$ = this.clientService.getClientInfo(this.address).pipe(
      tap(info => {
        const groups = new Map<string, WorkerGroupSummary>();
        for (const worker of info.workers) {
          let group = groups.get(worker.name);
          if (!group) {
            group = { sessionCount: 0, totalHashRate: 0, bestDifficulty: 0 };
            groups.set(worker.name, group);
          }
          group.sessionCount++;
          // Keep the existing per-session rounding and invalid-number behavior.
          group.totalHashRate += Math.floor(worker.hashRate);
          const difficulty = Number(worker.bestDifficulty);
          if (difficulty > group.bestDifficulty) {
            group.bestDifficulty = difficulty;
          }
        }
        this.workerGroups = groups;
      }),
      shareReplay({ refCount: true, bufferSize: 1 })
    );

    this.expandedRows$ = this.clientInfo$.pipe(map(info => {

      return info.workers.reduce<Record<string, boolean>>((pre, cur) => { pre[cur.name] = true; return pre; }, {});

    }));

    const documentStyle = getComputedStyle(document.documentElement);
    const textColor = documentStyle.getPropertyValue('--text-color');
    const textColorSecondary = documentStyle.getPropertyValue('--text-color-secondary');
    const surfaceBorder = documentStyle.getPropertyValue('--surface-border');


    this.chartData$ = combineLatest([this.clientService.getClientInfoChart(this.address),  this.networkInfo$]).pipe(
      map(([chartData, networkInfo]) => {

        this.networkInfo = networkInfo;
        const GROUP_SIZE = 12; //6 = 1 hour


        let hourlyData = [];

        for (let i = GROUP_SIZE; i < chartData.length; i += GROUP_SIZE) {
          let sum = 0;
          for (let j = GROUP_SIZE - 1; j >= 0; j--) {
            sum += Number(chartData[i - j].data);
          }
          sum = sum / GROUP_SIZE;
          hourlyData.push({ y: sum, x: chartData[i].label });
        }


        const data = chartData.map(d => { return { y: d.data, x: d.label } });

        return {
          labels: chartData.map(d => d.label),
          datasets: [
            {
              type: 'line',
              label: '2 Hour',
              data: hourlyData,
              fill: false,
              backgroundColor: documentStyle.getPropertyValue('--yellow-600'),
              borderColor: documentStyle.getPropertyValue('--yellow-600'),
              tension: .4,
              pointRadius: 1,
              borderWidth: 1
            },
            {
              type: 'line',
              label: '10 Minute',
              data: data,
              fill: false,
              backgroundColor: documentStyle.getPropertyValue('--primary-color'),
              borderColor: documentStyle.getPropertyValue('--primary-color'),
              tension: .4,
              pointRadius: 1,
              borderWidth: 1
            },

          ]
        }
      })
    );



    this.chartOptions = {
      maintainAspectRatio: false,
      plugins: {
        legend: {
          labels: {
            color: textColor
          }
        }
      },
      scales: {
        x: {
          type: 'time',
          time: {
            unit: 'hour', // Set the unit to 'minute'
          },
          ticks: {
            color: textColorSecondary
          },
          grid: {
            color: surfaceBorder,
            drawBorder: false,
            display: true
          }
        },
        y: {
          ticks: {
            color: textColorSecondary,
            callback: (value: number) => {
              return HashSuffixPipe.transform(value) + " - " + AverageTimeToBlockPipe.transform(value, this.networkInfo.difficulty);
            }
          },
          grid: {
            color: surfaceBorder,
            drawBorder: false
          }
        }
      }
    };

  }



}
