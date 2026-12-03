# 3D 실험 장치 재생성

[Blender 원본](../resources/sound-apparatus.blend)은 양끝이 열린 0.60 m 관을 절개한 조립 상태로 열립니다. 캐스팅·절삭 부품과 실링을 개별 편집할 수 있습니다. [실행용 GLB](../src/assets/sound-apparatus.glb)는 실험 조건과 표시 옵션에 따라 앱이 배치하는 중립 피벗을 담습니다.

Node.js와 잠긴 개발 의존성, Blender 4.4.3을 설치한 뒤 저장소에서 실행합니다.

```powershell
npm ci
& 'C:\Program Files\Blender Foundation\Blender 4.4\blender.exe' --background --factory-startup --python-exit-code 1 --python scripts/build-apparatus.py
```

[프로파일 생성기](../scripts/apparatus-profiles.mjs)는 시뮬레이션의 미터 단위 정의로 관 단면, 부싱과 관통 보어, 안장, 끝마개의 홈과 씰을 구성합니다. Blender 스크립트는 이 단면과 위치를 읽어 장치와 PBR 재질을 조립합니다. 렌더링용 GLB는 동일한 프로파일 메시를 재사용하고, 같은 재질의 고정 디테일을 병합합니다.

런타임은 이름 있는 노드로 조립체를 제어합니다. `TubeFull`과 `TubeCut`은 관 길이 및 절개 상태를, `CapDisk`와 `CapSeal`은 마개 이동 및 관찰용 씰 분리를 따라갑니다. `probe-carriage`, `ProbePost`, `ProbeArm`은 탐침 위치와 관의 분해 높이를 따라갑니다. 지지대와 레일 길이도 관 길이에 맞습니다. 탐침 케이블의 곡선, 눈금과 계측기 LCD, 공기의 압력색 및 움직임 표식은 현재 조건에서 계산합니다.

시간 축의 초는 화면 관찰 시계를 뜻합니다. 배속은 벽시계 시간에 대한 관찰 시계의 비율이고, 실제 음향 환산 시간은 선택한 모드의 실제 주기로 구합니다. 시계열은 현재 조건에서 해석식으로 복원하며, 최근 세 주기의 관찰 구간을 탐색할 수 있습니다. 관 조건·탐침 위치·직접 위상 지정·화면 주기를 바꾸면 기록 구간을 새로 시작합니다. 시점 이동은 재생을 멈춥니다. 저장 파일을 열면 기존처럼 위상이 복원되고 관찰 시계는 0초에서 시작합니다.
