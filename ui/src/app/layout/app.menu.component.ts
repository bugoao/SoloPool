import { Component, OnInit } from '@angular/core';
import { ActivatedRoute, ActivatedRouteSnapshot, NavigationEnd, Router } from '@angular/router';
import { filter, map, Observable, startWith, switchMap } from 'rxjs';

@Component({
  standalone: false,
    selector: 'app-menu',
    templateUrl: './app.menu.component.html'
})
export class AppMenuComponent implements OnInit {

    private params$!: Observable<any>;
    public model$!: Observable<any[]>;

    constructor(private router: Router, private activatedRoute: ActivatedRoute) { }

    ngOnInit() {

        const rootRoute = this.activatedRoute.root;
        const initialParams = this.extractRouteParams(rootRoute.snapshot);

        this.params$ = this.router.events
            .pipe(
                filter((event) => event instanceof NavigationEnd),
                map(() => this.activatedRoute),
                map((route) => {
                    while (route.firstChild) {
                        route = route.firstChild;
                    }
                    return route;
                }),
                filter((route) => route.outlet === 'primary'), // Adjust the outlet name if necessary
                switchMap((route) => route.params),
                startWith(initialParams)
            );

        this.model$ = this.params$.pipe(map(params => {

            return [
                {
                    label: 'Dashboard',
                    items: [
                        { label: 'Dashboard', icon: 'pi pi-fw pi-home', routerLink: [params.address] }
                    ]
                }

            ];

        }))


    }

    private extractRouteParams(routeSnapshot: ActivatedRouteSnapshot): any {
        let route = routeSnapshot;
        let params = {};

        while (route.firstChild) {
            route = route.firstChild;
        }

        if (route && route.params) {
            params = route.params;
        }

        return params;
    }


}
