import type { ReactElement } from "react";
import { useEffect, useEffectEvent, useRef } from "react";
import {
  AmbientLight,
  DirectionalLight,
  Group,
  PerspectiveCamera,
  Quaternion,
  Raycaster,
  Scene,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { Flight } from "../lib/flights";
import {
  createAtmosphereMesh,
  createEarthMesh,
  createMapLineMesh,
  createRouteMeshes,
  createStars,
  latLonToVector3,
} from "../lib/globe";

interface GlobeViewProps {
  readonly flights: readonly Flight[];
  readonly selectedAirline: string;
  readonly selectedYear: string;
  readonly onHoverFlight: (flight: Flight | null) => void;
}

interface PointerState {
  readonly x: number;
  readonly y: number;
}

interface InitialGlobeView {
  readonly cameraPosition: Vector3;
  readonly globeQuaternion: Quaternion;
}

export default function GlobeView({
  flights,
  selectedAirline,
  selectedYear,
  onHoverFlight,
}: GlobeViewProps): ReactElement {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const pointerRef = useRef<PointerState | null>(null);
  const handleHoverFlight = useEffectEvent(onHoverFlight);

  useEffect(() => {
    const container = containerRef.current;

    if (container === null) {
      return undefined;
    }

    const visibleFlights = flights.filter((flight) => {
      const matchesAirline = selectedAirline === "All" || flight.airline === selectedAirline;
      const matchesYear = selectedYear === "All" || flight.year === selectedYear;

      return matchesAirline && matchesYear;
    });

    const scene = new Scene();
    const initialGlobeView = calculateInitialGlobeView(flights);
    const initialAspect = container.clientWidth / container.clientHeight;
    const camera = new PerspectiveCamera(45, initialAspect, 0.1, 100);
    let cameraFitScale = calculateCameraFitScale(initialAspect);
    camera.position.copy(initialGlobeView.cameraPosition).multiplyScalar(cameraFitScale);

    const renderer = new WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, maxPixelRatio));
    renderer.setSize(container.clientWidth, container.clientHeight);
    container.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.045;
    controls.rotateSpeed = 0.46;
    controls.minDistance = 3.25;
    controls.maxDistance = 16;
    controls.autoRotate = false;

    let lastInteractionTime = performance.now();
    let lastRenderTime = 0;
    const markInteraction = (): void => {
      lastInteractionTime = performance.now();
    };
    controls.addEventListener("change", markInteraction);
    controls.addEventListener("start", markInteraction);

    const globeGroup = new Group();
    globeGroup.quaternion.copy(initialGlobeView.globeQuaternion);
    globeGroup.add(createEarthMesh());
    const mapLineMesh = createMapLineMesh();
    globeGroup.add(mapLineMesh);
    globeGroup.add(createAtmosphereMesh());

    const routeObjects = visibleFlights.map((flight) => {
      const routeMeshes = createRouteMeshes(flight);
      routeMeshes.line.userData = { flight };
      routeMeshes.glow.userData = { flight };
      globeGroup.add(routeMeshes.line);
      globeGroup.add(routeMeshes.glow);
      globeGroup.add(routeMeshes.traveler);
      globeGroup.add(routeMeshes.startMarker);
      globeGroup.add(routeMeshes.destinationMarker);

      return routeMeshes;
    });

    scene.add(globeGroup);
    scene.add(createStars());
    scene.add(new AmbientLight("#88d8ff", 1.1));

    const keyLight = new DirectionalLight("#9ad7ff", 2.2);
    keyLight.position.set(-4, 3, 5);
    scene.add(keyLight);

    const raycaster = new Raycaster();
    let animationFrameId = 0;
    let lastHoveredFlightId = "";

    const onResize = (): void => {
      const nextAspect = container.clientWidth / container.clientHeight;
      const nextCameraFitScale = calculateCameraFitScale(nextAspect);
      const cameraOffset = camera.position.clone().sub(controls.target);

      camera.position
        .copy(controls.target)
        .add(cameraOffset.multiplyScalar(nextCameraFitScale / cameraFitScale));
      cameraFitScale = nextCameraFitScale;
      camera.aspect = nextAspect;
      camera.updateProjectionMatrix();
      renderer.setSize(container.clientWidth, container.clientHeight);
    };

    const renderFrame = (): void => {
      animationFrameId = window.requestAnimationFrame(renderFrame);

      if (document.hidden) {
        return;
      }

      const now = performance.now();
      const isInteracting =
        pointerRef.current !== null || now - lastInteractionTime < interactionGraceMilliseconds;

      if (!isInteracting && now - lastRenderTime < idleFrameIntervalMilliseconds) {
        return;
      }

      lastRenderTime = now;
      controls.update();

      routeObjects.forEach((routeObject, index) => {
        const pulse = 0.68 + Math.sin(performance.now() * 0.002 + index * 0.45) * 0.24;
        routeObject.startMarker.material.opacity = pulse;
        const elapsedSeconds = performance.now() / 1000 + routeObject.travelOffsetSeconds;
        const progress =
          (elapsedSeconds % routeObject.travelDurationSeconds) / routeObject.travelDurationSeconds;
        routeObject.traveler.position.copy(routeObject.curve.getPointAt(progress));
      });

      const pointer = pointerRef.current;

      if (pointer !== null) {
        const normalizedPointer = new Vector2(
          (pointer.x / container.clientWidth) * 2 - 1,
          -(pointer.y / container.clientHeight) * 2 + 1,
        );
        raycaster.setFromCamera(normalizedPointer, camera);
        const intersections = raycaster.intersectObjects(
          routeObjects.flatMap((routeObject) => [routeObject.line, routeObject.glow]),
          false,
        );
        const firstFlight = intersections[0]?.object.userData.flight;

        if (isFlight(firstFlight)) {
          if (firstFlight.id !== lastHoveredFlightId) {
            lastHoveredFlightId = firstFlight.id;
            handleHoverFlight(firstFlight);
          }
        } else {
          if (lastHoveredFlightId !== "") {
            lastHoveredFlightId = "";
            handleHoverFlight(null);
          }
        }
      }

      renderer.render(scene, camera);
    };

    window.addEventListener("resize", onResize);
    renderFrame();

    return () => {
      window.cancelAnimationFrame(animationFrameId);
      controls.removeEventListener("change", markInteraction);
      controls.removeEventListener("start", markInteraction);
      window.removeEventListener("resize", onResize);
      controls.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      mapLineMesh.geometry.dispose();
      mapLineMesh.material.dispose();
      routeObjects.forEach((routeObject) => {
        routeObject.line.geometry.dispose();
        routeObject.glow.geometry.dispose();
        routeObject.traveler.geometry.dispose();
        routeObject.traveler.material.dispose();
        routeObject.startMarker.material.dispose();
        routeObject.destinationMarker.material.dispose();
      });
    };
  }, [flights, selectedAirline, selectedYear]);

  return (
    <div
      ref={containerRef}
      className="globe-canvas"
      onPointerLeave={() => {
        pointerRef.current = null;
        onHoverFlight(null);
      }}
      onPointerMove={(event) => {
        const bounds = event.currentTarget.getBoundingClientRect();
        pointerRef.current = {
          x: event.clientX - bounds.left,
          y: event.clientY - bounds.top,
        };
      }}
    />
  );
}

const maxPixelRatio = 1.5;
const interactionGraceMilliseconds = 1500;
const idleFrameIntervalMilliseconds = 1000 / 30;

function isFlight(value: unknown): value is Flight {
  return typeof value === "object" && value !== null && "start" in value && "destination" in value;
}

function calculateCameraFitScale(aspect: number): number {
  const comfortableAspect = 0.8;

  return Math.min(1.75, Math.max(1, comfortableAspect / aspect));
}

function calculateInitialGlobeView(flights: readonly Flight[]): InitialGlobeView {
  const centroid = calculateAirportCentroid(flights);
  const fallbackCameraPosition = new Vector3(0, 1.1, 6.3);

  if (centroid === null) {
    return {
      cameraPosition: fallbackCameraPosition,
      globeQuaternion: new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 2.25),
    };
  }

  const cameraPosition = calculateCentroidCameraPosition(centroid, fallbackCameraPosition.length());

  return {
    cameraPosition,
    globeQuaternion: calculateInitialGlobeQuaternion(centroid, cameraPosition),
  };
}

function calculateInitialGlobeQuaternion(centroid: Vector3, cameraPosition: Vector3): Quaternion {
  const centroidDirection = new Vector3(centroid.x, 0, centroid.z);
  const cameraDirection = new Vector3(cameraPosition.x, 0, cameraPosition.z);

  if (centroidDirection.lengthSq() < 0.000001 || cameraDirection.lengthSq() < 0.000001) {
    return new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 2.25);
  }

  return new Quaternion().setFromUnitVectors(
    centroidDirection.normalize(),
    cameraDirection.normalize(),
  );
}

function calculateCentroidCameraPosition(centroid: Vector3, cameraDistance: number): Vector3 {
  const horizontalLength = Math.sqrt(Math.max(0, 1 - centroid.y * centroid.y));

  return new Vector3(0, centroid.y * cameraDistance, horizontalLength * cameraDistance);
}

function calculateAirportCentroid(flights: readonly Flight[]): Vector3 | null {
  const centroid = new Vector3();

  flights.forEach((flight) => {
    centroid.add(latLonToVector3(flight.start.lat, flight.start.lon, 1).normalize());
    centroid.add(latLonToVector3(flight.destination.lat, flight.destination.lon, 1).normalize());
  });

  if (centroid.lengthSq() < 0.000001) {
    return null;
  }

  return centroid.normalize();
}
