"""Smart Fuzzy Typo Autocorrect & Hub Recommendation Engine for Route Search & Journey Planner."""

import difflib
import re
from typing import Dict, List, Optional, Tuple

from app.gtfs_store import get_india_bus_feeds, get_sqlite_conn, list_cached_feed_ids
from app.tn_districts import search_tn_district_stations

# Comprehensive canonical alias & spelling corrections for Tamil Nadu (all major hubs) & All-India
ALIAS_CORRECTIONS: Dict[str, str] = {
    "maduri": "Madurai",
    "madura": "Madurai",
    "madhurai": "Madurai",
    "madri": "Madurai",
    "mdu": "Madurai",
    "mattuthavani": "Mattuthavani, Madurai",
    "arapalayam": "Arapalayam, Madurai",
    "periyar": "Periyar Bus Stand, Madurai",
    "coimbator": "Coimbatore",
    "coimbatre": "Coimbatore",
    "koimbator": "Coimbatore",
    "coimbatoor": "Coimbatore",
    "kovai": "Coimbatore",
    "cbe": "Coimbatore",
    "gandhipuram": "Gandhipuram, Coimbatore",
    "ukkadam": "Ukkadam, Coimbatore",
    "singanallur": "Singanallur, Coimbatore",
    "trichy": "Tiruchirappalli",
    "tirchy": "Tiruchirappalli",
    "trchy": "Tiruchirappalli",
    "thiruchy": "Tiruchirappalli",
    "thiruchirapalli": "Tiruchirappalli",
    "tiruchirapalli": "Tiruchirappalli",
    "tanjore": "Thanjavur",
    "tanjavur": "Thanjavur",
    "thanjvur": "Thanjavur",
    "kanykumari": "Kanyakumari",
    "kanyakumri": "Kanyakumari",
    "kanniyakumari": "Kanyakumari",
    "cape comorin": "Kanyakumari",
    "nagercoil": "Nagercoil",
    "nagarcoil": "Nagercoil",
    "vadasery": "Vadasery, Nagercoil",
    "tirnelveli": "Tirunelveli",
    "tirunelvli": "Tirunelveli",
    "tirunelvelly": "Tirunelveli",
    "nellai": "Tirunelveli",
    "ooty": "Udhagamandalam",
    "ootacamund": "Udhagamandalam",
    "udagamandalam": "Udhagamandalam",
    "udagai": "Udhagamandalam",
    "tuticorin": "Thoothukudi",
    "thoothukdi": "Thoothukudi",
    "thuthukudi": "Thoothukudi",
    "koyambdu": "Koyambedu",
    "koyambed": "Koyambedu",
    "cmbt": "Koyambedu",
    "kilambakam": "Kilambakkam",
    "klambakkam": "Kilambakkam",
    "kcgbt": "Kilambakkam",
    "tambaram": "Tambaram",
    "tambram": "Tambaram",
    "thambram": "Tambaram",
    "broadwy": "Broadway",
    "guindy": "Guindy",
    "gundy": "Guindy",
    "adyar": "Adyar",
    "adayar": "Adyar",
    "velacheri": "Velachery",
    "velachery": "Velachery",
    "salem": "Salem",
    "salm": "Salem",
    "erode": "Erode",
    "irode": "Erode",
    "vellore": "Vellore",
    "velore": "Vellore",
    "tiruppur": "Tiruppur",
    "tirupur": "Tiruppur",
    "hosur": "Hosur",
    "krishnagiri": "Krishnagiri",
    "dharmapuri": "Dharmapuri",
    "namakkal": "Namakkal",
    "karur": "Karur",
    "dindigul": "Dindigul",
    "dindugal": "Dindigul",
    "theni": "Theni",
    "virudhunagar": "Virudhunagar",
    "sivakasi": "Sivakasi",
    "ramanathapuram": "Ramanathapuram",
    "ramnad": "Ramanathapuram",
    "rameswaram": "Rameswaram",
    "rameshwaram": "Rameswaram",
    "sivaganga": "Sivaganga",
    "karaikudi": "Karaikudi",
    "pudukkottai": "Pudukkottai",
    "pudukottai": "Pudukkottai",
    "cuddalore": "Cuddalore",
    "chidambaram": "Chidambaram",
    "villupuram": "Villupuram",
    "viluppuram": "Villupuram",
    "kallakurichi": "Kallakurichi",
    "tiruvannamalai": "Tiruvannamalai",
    "thiruvannamalai": "Tiruvannamalai",
    "kanchipuram": "Kanchipuram",
    "kancheepuram": "Kanchipuram",
    "chengalpattu": "Chengalpattu",
    "chengalpet": "Chengalpattu",
    "tiruvallur": "Tiruvallur",
    "nagapattinam": "Nagapattinam",
    "nagapatnam": "Nagapattinam",
    "mayiladuthurai": "Mayiladuthurai",
    "tiruvarur": "Tiruvarur",
    "kumbakonam": "Kumbakonam",
    "ariyalur": "Ariyalur",
    "perambalur": "Perambalur",
    "ranipet": "Ranipet",
    "tirupattur": "Tirupattur",
    "tenkasi": "Tenkasi",
    "pollachi": "Pollachi",
    "palani": "Palani",
    "kodaikanal": "Kodaikanal",
    "yercaud": "Yercaud",
    "pondy": "Puducherry",
    "pondicherry": "Puducherry",
    "chenai": "Chennai",
    "channai": "Chennai",
    "madras": "Chennai",
    "banglore": "Bengaluru",
    "bangalore": "Bengaluru",
    "bengalor": "Bengaluru",
    "blr": "Bengaluru",
    "hydrabad": "Hyderabad",
    "hyderbad": "Hyderabad",
    "tirupathi": "Tirupati",
    "tirupathy": "Tirupati",
    "cochin": "Kochi",
    "trivandrum": "Thiruvananthapuram",
    "vijaywada": "Vijayawada",
    "vishakhapatnam": "Visakhapatnam",
    "vizag": "Visakhapatnam",
    "mumbay": "Mumbai",
    "bombay": "Mumbai",
    "poona": "Pune",
    "ahmdabad": "Ahmedabad",
    "deli": "Delhi",
    "new delhi": "Delhi",
    "calcutta": "Kolkata",
}

CANONICAL_HUBS: List[Tuple[str, str, str]] = [
    ("Chennai Central / Broadway", "mtc", "Tamil Nadu"),
    ("Koyambedu (CMBT), Chennai", "mtc", "Tamil Nadu"),
    ("Kilambakkam (KCBT), Chennai", "mtc", "Tamil Nadu"),
    ("Tambaram, Chennai", "mtc", "Tamil Nadu"),
    ("Guindy, Chennai", "mtc", "Tamil Nadu"),
    ("Adyar, Chennai", "mtc", "Tamil Nadu"),
    ("Velachery, Chennai", "mtc", "Tamil Nadu"),
    ("T. Nagar, Chennai", "mtc", "Tamil Nadu"),
    ("Madurai (Mattuthavani)", "tnstc", "Tamil Nadu"),
    ("Coimbatore (Gandhipuram)", "tnstc", "Tamil Nadu"),
    ("Tiruchirappalli (Trichy)", "tnstc", "Tamil Nadu"),
    ("Salem", "tnstc", "Tamil Nadu"),
    ("Tirunelveli", "tnstc", "Tamil Nadu"),
    ("Kanyakumari", "tnstc", "Tamil Nadu"),
    ("Nagercoil", "tnstc", "Tamil Nadu"),
    ("Erode", "tnstc", "Tamil Nadu"),
    ("Tiruppur", "tnstc", "Tamil Nadu"),
    ("Vellore", "tnstc", "Tamil Nadu"),
    ("Thanjavur", "tnstc", "Tamil Nadu"),
    ("Thoothukudi", "tnstc", "Tamil Nadu"),
    ("Dindigul", "tnstc", "Tamil Nadu"),
    ("Karur", "tnstc", "Tamil Nadu"),
    ("Hosur", "tnstc", "Tamil Nadu"),
    ("Krishnagiri", "tnstc", "Tamil Nadu"),
    ("Dharmapuri", "tnstc", "Tamil Nadu"),
    ("Namakkal", "tnstc", "Tamil Nadu"),
    ("Cuddalore", "tnstc", "Tamil Nadu"),
    ("Chidambaram", "tnstc", "Tamil Nadu"),
    ("Villupuram", "tnstc", "Tamil Nadu"),
    ("Kallakurichi", "tnstc", "Tamil Nadu"),
    ("Tiruvannamalai", "tnstc", "Tamil Nadu"),
    ("Kanchipuram", "tnstc", "Tamil Nadu"),
    ("Chengalpattu", "tnstc", "Tamil Nadu"),
    ("Tiruvallur", "tnstc", "Tamil Nadu"),
    ("Nagapattinam", "tnstc", "Tamil Nadu"),
    ("Mayiladuthurai", "tnstc", "Tamil Nadu"),
    ("Tiruvarur", "tnstc", "Tamil Nadu"),
    ("Kumbakonam", "tnstc", "Tamil Nadu"),
    ("Pudukkottai", "tnstc", "Tamil Nadu"),
    ("Sivaganga", "tnstc", "Tamil Nadu"),
    ("Karaikudi", "tnstc", "Tamil Nadu"),
    ("Ramanathapuram", "tnstc", "Tamil Nadu"),
    ("Rameswaram", "tnstc", "Tamil Nadu"),
    ("Virudhunagar", "tnstc", "Tamil Nadu"),
    ("Theni", "tnstc", "Tamil Nadu"),
    ("Tenkasi", "tnstc", "Tamil Nadu"),
    ("Ariyalur", "tnstc", "Tamil Nadu"),
    ("Perambalur", "tnstc", "Tamil Nadu"),
    ("Ranipet", "tnstc", "Tamil Nadu"),
    ("Tirupattur", "tnstc", "Tamil Nadu"),
    ("Udhagamandalam (Ooty)", "tnstc", "Tamil Nadu"),
    ("Kodaikanal", "tnstc", "Tamil Nadu"),
    ("Pollachi", "tnstc", "Tamil Nadu"),
    ("Puducherry", "tnstc", "Puducherry"),
    ("Bengaluru", "bengaluru", "Karnataka"),
    ("Tirupati", "apsrtc", "Andhra Pradesh"),
    ("Hyderabad", "tgsrtc", "Telangana"),
    ("Kochi", "kochi", "Kerala"),
    ("Thiruvananthapuram", "thiruvananthapuram", "Kerala"),
    ("Mumbai", "mumbai", "Maharashtra"),
    ("Pune", "pune", "Maharashtra"),
    ("Delhi", "delhi", "Delhi"),
    ("Ahmedabad", "ahmedabad", "Gujarat"),
    ("Kolkata", "kolkata", "West Bengal"),
]


def autocorrect_place_query(raw: str) -> Tuple[str, Optional[str]]:
    """Return (resolved_query, did_you_mean_label_if_corrected)."""
    clean = re.sub(r"\s+", " ", (raw or "").strip())
    if len(clean) < 2:
        return clean, None

    low = clean.lower()
    if low in ALIAS_CORRECTIONS:
        fixed = ALIAS_CORRECTIONS[low]
        if fixed.lower() != low:
            return fixed, fixed
        return fixed, None

    # Fuzzy match against canonical hub short names and alias keys
    hub_names = [h[0].split(",")[0].split("(")[0].strip() for h in CANONICAL_HUBS]
    candidates = list(dict.fromkeys(list(ALIAS_CORRECTIONS.keys()) + hub_names))
    best_match = difflib.get_close_matches(low, [c.lower() for c in candidates], n=1, cutoff=0.72)
    if best_match:
        bm = best_match[0]
        if bm in ALIAS_CORRECTIONS:
            fixed = ALIAS_CORRECTIONS[bm]
            if fixed.lower() != low:
                return fixed, fixed
        for h_name in hub_names:
            if h_name.lower() == bm and h_name.lower() != low:
                return h_name, h_name

    return clean, None


def get_suggestions(
    q: str,
    state: Optional[str] = None,
    network: str = "all",
    mode: str = "routes",
    limit: int = 8,
) -> dict:
    """Build typo autocorrection + curated primary hub recommendations."""
    raw = (q or "").strip()
    if len(raw) < 2:
        return {"query": raw, "did_you_mean": None, "corrected_query": None, "items": []}

    effective_q, did_you_mean = autocorrect_place_query(raw)
    search_token = effective_q.split(",")[0].strip()
    low_q = search_token.lower()

    items: List[dict] = []
    seen_labels: set[str] = set()

    # 1. Rank Canonical Hubs first (reserve room for all-38 TN District Local Stops in 'routes' mode)
    hub_scored: List[Tuple[int, float, Tuple[str, str, str]]] = []
    for hub_label, fid, st in CANONICAL_HUBS:
        if state and state not in ("All India", "") and st.lower() != state.lower():
            continue
        hl = hub_label.lower()
        if hl.startswith(low_q):
            hub_scored.append((0, 1.0, (hub_label, fid, st)))
        elif low_q in hl:
            hub_scored.append((1, 0.9, (hub_label, fid, st)))
        else:
            ratio = difflib.SequenceMatcher(None, low_q, hl.split("(")[0].strip()).ratio()
            if ratio >= 0.62:
                hub_scored.append((2, ratio, (hub_label, fid, st)))

    hub_cap = max(2, limit // 2) if mode != "journey" else limit
    hub_scored.sort(key=lambda x: (x[0], -x[1], len(x[2][0])))
    for _, _, (hub_label, fid, st) in hub_scored[:hub_cap]:
        if hub_label.lower() not in seen_labels:
            seen_labels.add(hub_label.lower())
            items.append(
                {
                    "label": hub_label,
                    "clean_name": hub_label.split(",")[0].split("(")[0].strip(),
                    "feed_id": fid,
                    "state": st,
                    "category": "Primary Hub",
                }
            )

    # 2. Merge All-38 Tamil Nadu District & Local Bus Stands (Coimbatore, Madurai, Salem, Chengalpattu, Ranipet, etc.)
    if (not state or state in ("All India", "", "Tamil Nadu")) and network in ("all", "tnstc", ""):
        tn_osm_hits = search_tn_district_stations(q=search_token, limit=limit)
        for st_hit in tn_osm_hits:
            if len(items) >= limit:
                break
            if st_hit.stop_name.lower() in seen_labels:
                continue
            seen_labels.add(st_hit.stop_name.lower())
            clean_nm = st_hit.stop_name.split(",")[0].strip() if mode == "journey" else st_hit.stop_name
            dist_tag = (st_hit.network_name or "").replace("TN District Bus Hub (", "").rstrip(")")
            items.append(
                {
                    "label": clean_nm if mode == "journey" else f"{st_hit.stop_name} ({dist_tag})" if dist_tag else st_hit.stop_name,
                    "clean_name": clean_nm,
                    "stop_id": st_hit.stop_id,
                    "feed_id": "tnstc",
                    "state": "Tamil Nadu",
                    "category": f"Local Stop • {dist_tag}" if (mode != "journey" and dist_tag) else "District Hub",
                }
            )

    # 3. In 'routes' mode, also search cached SQLite bus stops + fuzzy fallback for local stops
    if mode != "journey" and len(items) < limit:
        cached = set(list_cached_feed_ids())
        feeds = get_india_bus_feeds()
        target_fids: List[str] = []
        if network and network not in ("all", "") and network in cached:
            target_fids = [network]
        elif state and state not in ("All India", ""):
            target_fids = [f["feed_id"] for f in feeds if f["state"].lower() == state.lower() and f["feed_id"] in cached]
        else:
            for pref in ("tnstc", "mtc"):
                if pref in cached:
                    target_fids.append(pref)
            for f_id in sorted(cached):
                if f_id not in target_fids:
                    target_fids.append(f_id)
            target_fids = target_fids[:6]

        for fid in target_fids:
            if len(items) >= limit:
                break
            meta = next((f for f in feeds if f["feed_id"] == fid), {})
            conn = get_sqlite_conn(fid)
            try:
                rows = conn.execute(
                    """
                    SELECT stop_id, stop_name
                    FROM stops
                    WHERE stop_name LIKE ?
                    ORDER BY
                      CASE WHEN LOWER(stop_name) = LOWER(?) THEN 0
                           WHEN stop_name LIKE ? THEN 1
                           ELSE 2 END,
                      LENGTH(stop_name),
                      stop_name
                    LIMIT 12
                    """,
                    (f"%{search_token}%", search_token, f"{search_token}%"),
                ).fetchall()

                # Fuzzy fallback inside feed ONLY if no canonical hub or exact stop matched globally yet
                if not rows and len(items) == 0 and len(search_token) >= 3:
                    first_ch = search_token[0]
                    cand_rows = conn.execute(
                        "SELECT stop_id, stop_name FROM stops WHERE stop_name LIKE ? LIMIT 450",
                        (f"{first_ch}%",),
                    ).fetchall()
                    scored = []
                    for r in cand_rows:
                        r_score = difflib.SequenceMatcher(None, low_q, r["stop_name"].lower()).ratio()
                        if r_score >= 0.68:
                            scored.append((r_score, r))
                    scored.sort(key=lambda x: -x[0])
                    rows = [x[1] for x in scored[:8]]
                    if rows and not did_you_mean:
                        did_you_mean = rows[0]["stop_name"]

                for r in rows:
                    sname = r["stop_name"].strip()
                    if sname.lower() in seen_labels:
                        continue
                    seen_labels.add(sname.lower())
                    items.append(
                        {
                            "label": sname,
                            "clean_name": sname,
                            "stop_id": r["stop_id"],
                            "feed_id": fid,
                            "state": meta.get("state") or "India",
                            "category": "Bus Stand" if ("bus" in sname.lower() or "terminus" in sname.lower() or "stand" in sname.lower()) else "Bus Stop",
                        }
                    )
                    if len(items) >= limit:
                        break
            finally:
                conn.close()

    return {
        "query": raw,
        "did_you_mean": did_you_mean,
        "corrected_query": effective_q if did_you_mean else None,
        "items": items[:limit],
    }
