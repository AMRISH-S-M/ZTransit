from typing import List, Optional
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware

from app.db import get_connection
from app.gps_validator import fetch_network_status, fetch_verified_live_vehicles
from app.models import (
    CityNetwork,
    DepartureItem,
    JourneyLeg,
    JourneyOption,
    LiveVehiclesResponse,
    NetworkStatus,
    OrderedStop,
    RouteDetail,
    RouteSummary,
    StopSummary,
)

app = FastAPI(
    title="Z Transit API",
    description="Public Transport Application API backed by Reclaim City GTFS/GTFS-RT and Neon PostgreSQL.",
    version="1.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/v1/cities", response_model=List[CityNetwork])
def list_cities():
    with get_connection() as conn, conn.cursor() as cur:
        cur.execute(
            "SELECT feed_id, network_name, state, city, has_realtime, realtime_network_id FROM feeds ORDER BY network_name"
        )
        rows = cur.fetchall()
    return [
        CityNetwork(
            feed_id=r[0],
            network_name=r[1],
            state=r[2],
            city=r[3],
            has_realtime=r[4],
            realtime_network_id=r[5],
        )
        for r in rows
    ]


@app.get("/api/v1/routes", response_model=List[RouteSummary])
def search_routes(
    network: str = Query("mtc"),
    q: str = Query("", description="Search by route number or name"),
    limit: int = Query(30, ge=1, le=100),
):
    like_q = f"%{q.strip()}%"
    with get_connection() as conn, conn.cursor() as cur:
        cur.execute(
            """
            SELECT route_id, route_short_name, route_long_name, route_type, agency_id
            FROM routes
            WHERE feed_id = %s
              AND (route_short_name ILIKE %s OR route_long_name ILIKE %s OR route_id ILIKE %s)
            ORDER BY
              CASE WHEN route_short_name ILIKE %s THEN 0 ELSE 1 END,
              route_short_name,
              route_long_name
            LIMIT %s
            """,
            (network, like_q, like_q, like_q, f"{q.strip()}%", limit),
        )
        rows = cur.fetchall()
    return [
        RouteSummary(
            route_id=r[0],
            route_short_name=r[1] or r[0],
            route_long_name=r[2] or "",
            route_type=r[3] or 3,
            agency_id=r[4],
        )
        for r in rows
    ]


@app.get("/api/v1/routes/{route_id}", response_model=RouteDetail)
def get_route_detail(route_id: str, network: str = Query("mtc")):
    with get_connection() as conn, conn.cursor() as cur:
        cur.execute(
            "SELECT route_id, route_short_name, route_long_name, route_type, agency_id FROM routes WHERE feed_id = %s AND route_id = %s",
            (network, route_id),
        )
        r = cur.fetchone()
        if not r:
            raise HTTPException(status_code=404, detail="Route not found")

        route = RouteSummary(
            route_id=r[0],
            route_short_name=r[1] or r[0],
            route_long_name=r[2] or "",
            route_type=r[3] or 3,
            agency_id=r[4],
        )

        # Pick a representative trip for this route
        cur.execute(
            "SELECT trip_id, trip_headsign, shape_id FROM trips WHERE feed_id = %s AND route_id = %s LIMIT 1",
            (network, route_id),
        )
        trip_row = cur.fetchone()
        if not trip_row:
            return RouteDetail(route=route)

        trip_id, headsign, shape_id = trip_row

        cur.execute(
            """
            SELECT st.stop_sequence, s.stop_id, s.stop_name, s.stop_lat, s.stop_lon, st.arrival_time, st.departure_time
            FROM stop_times st
            JOIN stops s ON s.feed_id = st.feed_id AND s.stop_id = st.stop_id
            WHERE st.feed_id = %s AND st.trip_id = %s
            ORDER BY st.stop_sequence
            """,
            (network, trip_id),
        )
        stops = [
            OrderedStop(
                stop_sequence=row[0],
                stop_id=row[1],
                stop_name=row[2],
                stop_lat=row[3],
                stop_lon=row[4],
                arrival_time=row[5],
                departure_time=row[6],
            )
            for row in cur.fetchall()
        ]

        shape_pts: List[List[float]] = []
        if shape_id:
            cur.execute(
                """
                SELECT shape_pt_lon, shape_pt_lat
                FROM shapes
                WHERE feed_id = %s AND shape_id = %s
                ORDER BY shape_pt_sequence
                """,
                (network, shape_id),
            )
            shape_pts = [[row[0], row[1]] for row in cur.fetchall()]

    return RouteDetail(
        route=route,
        trip_id=trip_id,
        trip_headsign=headsign,
        stops=stops,
        shape=shape_pts,
    )


@app.get("/api/v1/stops", response_model=List[StopSummary])
def search_stops(
    network: str = Query("mtc"),
    q: str = Query("", description="Search stop name"),
    lat: Optional[float] = Query(None),
    lon: Optional[float] = Query(None),
    limit: int = Query(30, ge=1, le=100),
):
    with get_connection() as conn, conn.cursor() as cur:
        if lat is not None and lon is not None and not q.strip():
            # Nearest stops using equirectangular approximation
            cur.execute(
                """
                SELECT stop_id, stop_code, stop_name, stop_lat, stop_lon,
                       (6371 * acos(LEAST(1.0, GREATEST(-1.0,
                           cos(radians(%s)) * cos(radians(stop_lat)) * cos(radians(stop_lon) - radians(%s)) +
                           sin(radians(%s)) * sin(radians(stop_lat))
                       )))) AS dist_km
                FROM stops
                WHERE feed_id = %s
                ORDER BY dist_km
                LIMIT %s
                """,
                (lat, lon, lat, network, limit),
            )
            rows = cur.fetchall()
            return [
                StopSummary(
                    stop_id=r[0],
                    stop_code=r[1],
                    stop_name=r[2],
                    stop_lat=r[3],
                    stop_lon=r[4],
                    distance_km=round(float(r[5]), 2),
                )
                for r in rows
            ]

        like_q = f"%{q.strip()}%"
        cur.execute(
            """
            SELECT stop_id, stop_code, stop_name, stop_lat, stop_lon
            FROM stops
            WHERE feed_id = %s AND (stop_name ILIKE %s OR stop_id ILIKE %s)
            ORDER BY stop_name
            LIMIT %s
            """,
            (network, like_q, like_q, limit),
        )
        rows = cur.fetchall()
    return [
        StopSummary(
            stop_id=r[0],
            stop_code=r[1],
            stop_name=r[2],
            stop_lat=r[3],
            stop_lon=r[4],
        )
        for r in rows
    ]


@app.get("/api/v1/stops/{stop_id}/departures", response_model=List[DepartureItem])
def get_stop_departures(
    stop_id: str,
    network: str = Query("mtc"),
    limit: int = Query(25, ge=1, le=100),
):
    with get_connection() as conn, conn.cursor() as cur:
        cur.execute(
            """
            SELECT st.trip_id, t.route_id, r.route_short_name, r.route_long_name, t.trip_headsign, st.departure_time
            FROM stop_times st
            JOIN trips t ON t.feed_id = st.feed_id AND t.trip_id = st.trip_id
            JOIN routes r ON r.feed_id = t.feed_id AND r.route_id = t.route_id
            WHERE st.feed_id = %s AND st.stop_id = %s
            ORDER BY st.departure_time
            LIMIT %s
            """,
            (network, stop_id, limit),
        )
        rows = cur.fetchall()
    return [
        DepartureItem(
            trip_id=r[0],
            route_id=r[1],
            route_short_name=r[2] or r[1],
            route_long_name=r[3] or "",
            trip_headsign=r[4],
            departure_time=r[5] or "",
        )
        for r in rows
    ]


@app.get("/api/v1/journeys", response_model=List[JourneyOption])
def plan_journey(
    from_stop_id: str = Query(...),
    to_stop_id: str = Query(...),
    network: str = Query("mtc"),
    limit: int = Query(5, ge=1, le=15),
):
    if from_stop_id == to_stop_id:
        raise HTTPException(status_code=400, detail="Origin and destination stops must be different")

    with get_connection() as conn, conn.cursor() as cur:
        cur.execute(
            """
            SELECT DISTINCT ON (t.route_id)
                t.route_id, r.route_short_name, r.route_long_name,
                s1.stop_id, s1.stop_name, s2.stop_id, s2.stop_name,
                st1.departure_time, st2.arrival_time,
                (st2.stop_sequence - st1.stop_sequence) AS stops_count,
                t.shape_id
            FROM stop_times st1
            JOIN stop_times st2 ON st1.feed_id = st2.feed_id AND st1.trip_id = st2.trip_id
            JOIN trips t ON t.feed_id = st1.feed_id AND t.trip_id = st1.trip_id
            JOIN routes r ON r.feed_id = t.feed_id AND r.route_id = t.route_id
            JOIN stops s1 ON s1.feed_id = st1.feed_id AND s1.stop_id = st1.stop_id
            JOIN stops s2 ON s2.feed_id = st2.feed_id AND s2.stop_id = st2.stop_id
            WHERE st1.feed_id = %s
              AND st1.stop_id = %s
              AND st2.stop_id = %s
              AND st2.stop_sequence > st1.stop_sequence
            ORDER BY t.route_id, st1.departure_time
            LIMIT %s
            """,
            (network, from_stop_id, to_stop_id, limit),
        )
        rows = cur.fetchall()

        options: List[JourneyOption] = []
        for row in rows:
            shape_pts: List[List[float]] = []
            if row[10]:
                cur.execute(
                    "SELECT shape_pt_lon, shape_pt_lat FROM shapes WHERE feed_id = %s AND shape_id = %s ORDER BY shape_pt_sequence",
                    (network, row[10]),
                )
                shape_pts = [[p[0], p[1]] for p in cur.fetchall()]

            leg = JourneyLeg(
                route_id=row[0],
                route_short_name=row[1] or row[0],
                route_long_name=row[2] or "",
                from_stop_id=row[3],
                from_stop_name=row[4],
                to_stop_id=row[5],
                to_stop_name=row[6],
                departure_time=row[7] or "",
                arrival_time=row[8] or "",
                stops_count=int(row[9]),
                shape=shape_pts,
            )
            options.append(JourneyOption(type="direct", total_stops=leg.stops_count, legs=[leg]))

    return options


@app.get("/api/v1/vehicles/live", response_model=LiveVehiclesResponse)
def get_live_vehicles(network: str = Query("mtc")):
    return fetch_verified_live_vehicles(network=network)


@app.get("/api/v1/networks/{network_id}/status", response_model=NetworkStatus)
def get_network_status(network_id: str):
    return fetch_network_status(network_id=network_id)
