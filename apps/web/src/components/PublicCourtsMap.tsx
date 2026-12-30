import "leaflet/dist/leaflet.css";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Map as LeafletMap, Popup, TileLayer } from "leaflet";

type Location = { name: string; latitude: number; longitude: number };

export function PublicCourtsMap<T extends Location>({ city, locations, onUnavailable, renderDetail }: {
  city: string;
  locations: readonly T[];
  onUnavailable: () => void;
  renderDetail: (court: T) => ReactNode;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<{ view: LeafletMap; leaflet: typeof import("leaflet") }>();
  const [detail, setDetail] = useState<{ court: T; content: HTMLDivElement; popup: Popup }>();
  useLayoutEffect(() => {
    if (detail && locations.includes(detail.court)) {
      detail.popup.update();
      detail.content.querySelector("h2")?.focus({ preventScroll: true });
    }
  }, [detail, locations]);
  useEffect(() => {
    let active = true;
    let view: LeafletMap | undefined;
    let tiles: TileLayer | undefined;
    const unavailable = () => { if (active) onUnavailable(); };
    void import("leaflet").then((leaflet) => {
      if (!active || !container.current) return;
      const animate = !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      view = leaflet.map(container.current, {
        scrollWheelZoom: false, zoomAnimation: animate, fadeAnimation: animate, markerZoomAnimation: animate,
      });
      tiles = leaflet.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      }).on("tileerror", unavailable).addTo(view);
      setMap({ view, leaflet });
    }).catch(unavailable);
    return () => {
      active = false;
      tiles?.off("tileerror", unavailable);
      view?.remove();
    };
  }, [onUnavailable]);

  useEffect(() => {
    if (!map) return;
    const { view, leaflet } = map;
    if (locations.length) {
      const bounds = leaflet.latLngBounds(locations.map(({ latitude, longitude }) => [latitude, longitude]));
      view.fitBounds(bounds, { padding: [24, 24], maxZoom: 15, animate: false });
    }
    const pins = leaflet.featureGroup().addTo(view);
    let removing = false;
    const icon = leaflet.divIcon({ className: "cs-court-pin", iconSize: [44, 44] });
    for (const court of locations) {
      const { name, latitude, longitude } = court;
      const content = document.createElement("div");
      content.className = "cs-court-popup";
      const marker = leaflet.marker([latitude, longitude], { icon, title: name }).bindPopup(content, {
        maxWidth: Math.max(50, Math.min(260, view.getSize().x - 60)),
        autoPanPaddingTopLeft: [10, 64],
      }).addTo(pins);
      const pin = marker.getElement();
      pin?.setAttribute("aria-label", name);
      pin?.setAttribute("aria-expanded", "false");
      pin?.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        marker.openPopup();
      });
      const closeOnEscape = (event: KeyboardEvent) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        marker.closePopup();
      };
      marker.on("popupopen", ({ popup }) => {
        popup.getElement()?.addEventListener("keydown", closeOnEscape);
        pin?.setAttribute("aria-expanded", "true");
        setDetail({ court, content, popup });
      });
      marker.on("popupclose", ({ popup }) => {
        const element = popup.getElement();
        element?.removeEventListener("keydown", closeOnEscape);
        pin?.setAttribute("aria-expanded", "false");
        if (!removing && pin?.isConnected) pin.focus({ preventScroll: true });
        setDetail((current) => current?.popup === popup ? undefined : current);
      });
    }
    return () => {
      removing = true;
      pins.remove();
    };
  }, [locations, map]);

  return <div className="cs-court-map-frame">
    <div ref={container} className="cs-court-map" role="region" aria-label={`Map of ${city} public tennis courts`} />
    {detail && locations.includes(detail.court) && createPortal(renderDetail(detail.court), detail.content)}
  </div>;
}
