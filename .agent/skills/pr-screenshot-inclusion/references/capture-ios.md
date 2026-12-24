# iOS 앱 캡처

프로젝트의 iOS 빌드 설정과 테스트에서 Xcode 버전, Simulator 런타임과 조작 도구를 찾는다. 캡처에는 macOS와 Xcode 도구를 사용한다.

1. 검증용 Simulator를 시작하고 `xcrun simctl list devices booted`에서 대상 기기의 UDID를 확인한다. 검증 SHA에서 빌드한 Simulator용 앱을 해당 대상에 설치하고 합성 데이터 환경으로 시작한다. 기기 모델, iOS 버전, 화면 방향을 기록한다. [Apple 명령줄 기기 도구](https://developer.apple.com/documentation/xcode/interacting-with-devices-using-the-command-line)
2. 시나리오 시작 전에 Xcode 콘솔이나 프로젝트의 계측으로 대상 앱 로그를 수집한다. 앱의 충돌과 오류를 확인한다. 네트워크 진단은 프로젝트가 설정한 앱 계측이나 테스트 서버 로그 등을 사용해 시나리오의 요청과 오류를 확인한다.
3. 프로젝트의 검증 도구에서 탭, 스와이프, 입력 등 실제 조작을 실행한다. 기대 상태를 확인한 직후, 같은 Simulator의 화면을 PNG로 저장한다. `ios_udid`는 대상 기기의 UDID, `capture_path`는 공통 절차에서 정한 PNG 경로다. [Apple Simulator 스크린샷](https://developer.apple.com/library/archive/documentation/IDEs/Conceptual/iOS_Simulator_Guide/InteractingwiththeiOSSimulator/InteractingwiththeiOSSimulator.html)

   ```bash
   xcrun simctl io "$ios_udid" screenshot "$capture_path"
   ```

4. 생성한 PNG를 열어 해당 시나리오의 앱 화면과 상태가 담겼는지 확인한다. 캡처에 실패하면 이미지 게시 단계에서 누락 사유를 기록한다. 이번에 시작한 로그 수집, 앱 세션, Simulator를 프로젝트 절차에 따라 종료한다.
