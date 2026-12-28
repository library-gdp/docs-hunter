pipeline {
  agent { label 'docker-host' }
  triggers {
    GenericTrigger(
      tokenCredentialId: 'docs-hunter-cd-webhook',
      genericHeaderVariables: [[key: 'X-GitHub-Event']],
      genericVariables: [
        [key: 'GH_REPO', value: '$.repository.full_name'],
        [key: 'GH_ACTION', value: '$.action'],
        [key: 'GH_WORKFLOW', value: '$.workflow.path'],
        [key: 'GH_EVENT', value: '$.workflow_run.event'],
        [key: 'GH_BRANCH', value: '$.workflow_run.head_branch'],
        [key: 'GH_RESULT', value: '$.workflow_run.conclusion'],
        [key: 'GH_RUN_ID', value: '$.workflow_run.id'],
        [key: 'GH_ATTEMPT', value: '$.workflow_run.run_attempt'],
        [key: 'GH_TITLE', value: '$.workflow_run.display_title']
      ],
      // ci.yml uses run-name "CI <version>". Only uppercase -SNAPSHOT skips latest.
      regexpFilterText: '$x_github_event:$GH_REPO:$GH_ACTION:$GH_WORKFLOW:$GH_EVENT:$GH_BRANCH:$GH_RESULT:$GH_RUN_ID-$GH_ATTEMPT:$GH_TITLE',
      regexpFilterExpression: '^workflow_run:library-gdp/docs-hunter:completed:[.]github/workflows/ci[.]yml:workflow_dispatch:main:success:[1-9][0-9]*-[1-9][0-9]*:CI [0-9][0-9A-Za-z.-]{0,127}(?<!-SNAPSHOT)$',
      causeString: 'GitHub $GH_TITLE ($GH_RUN_ID-$GH_ATTEMPT)',
      printPostContent: false,
      printContributedVariables: false,
      silentResponse: true
    )
  }
  parameters {
    booleanParam(name: 'BOOTSTRAP', defaultValue: false, description: '최초 계정·프로젝트 생성 (current가 없어야 함, 운영 스모크 생략)')
    booleanParam(name: 'MIGRATE_DOCUMENT_VOLUME', defaultValue: false, description: 'DB 본문을 문서 볼륨으로 최초 1회 이관 (쓰기 차단 필수, 서비스 중단, 기존 본문 열 삭제)')
    booleanParam(name: 'SMOKE_TEST', defaultValue: false, description: '일반 배포 후 실제 문서 렌더링 검사 (최초 설치 시 무시)')
  }
  options {
    disableConcurrentBuilds()
    disableRestartFromStage()
  }
  environment {
    HOME = "${env.WORKSPACE}/.ci-home"
    CI = 'true'
  }
  stages {
    stage('Deploy Production') {
      agent {
        docker {
          image 'node:24.20.0-bookworm'
          reuseNode true
          // OpenSSH needs a passwd entry for the Jenkins agent UID.
          args '--add-host=host.docker.internal:host-gateway -v /etc/passwd:/etc/passwd:ro'
        }
      }
      steps {
        // production-config.mjs loads yaml from @hunter/auth.
        sh 'corepack pnpm --filter @hunter/auth install --prod --frozen-lockfile --ignore-scripts'
        withCredentials([
          usernamePassword(credentialsId: 'docs-hunter-prod-postgres', usernameVariable: 'POSTGRES_USER', passwordVariable: 'POSTGRES_PASSWORD'),
          sshUserPrivateKey(credentialsId: 'docs-hunter-prod-ssh', keyFileVariable: 'PROD_KEY', usernameVariable: 'PROD_USER'),
          file(credentialsId: 'docs-hunter-prod-known-hosts', variable: 'PROD_KNOWN_HOSTS')
        ]) {
          script {
            env.MIGRATE_DOCUMENT_VOLUME = params.MIGRATE_DOCUMENT_VOLUME ? 'true' : 'false'
            if (params.BOOTSTRAP && params.MIGRATE_DOCUMENT_VOLUME) {
              error('BOOTSTRAP and MIGRATE_DOCUMENT_VOLUME are mutually exclusive')
            }
            if (!currentBuild.getBuildCauses('org.jenkinsci.plugins.gwt.GenericCause').isEmpty()) {
              if (params.BOOTSTRAP || params.MIGRATE_DOCUMENT_VOLUME || params.SMOKE_TEST) {
                error('GitHub webhooks cannot select manual deployment options')
              }
              sh 'GITHUB_WEBHOOK=true BOOTSTRAP=false SMOKE_TEST=false bash deploy/production.sh'
            } else if (params.BOOTSTRAP) {
              withCredentials([usernamePassword(credentialsId: 'docs-hunter-prod-bootstrap', usernameVariable: 'AUTH_USERNAME', passwordVariable: 'AUTH_PASSWORD')]) {
                sh 'BOOTSTRAP=true bash deploy/production.sh'
              }
            } else if (params.SMOKE_TEST) {
              withCredentials([string(credentialsId: 'docs-hunter-prod-smoke-token', variable: 'SMOKE_TOKEN')]) {
                sh 'BOOTSTRAP=false SMOKE_TEST=true bash deploy/production.sh'
              }
            } else {
              sh 'BOOTSTRAP=false SMOKE_TEST=false bash deploy/production.sh'
            }
          }
        }
      }
    }
  }
  post {
    cleanup {
      deleteDir()
    }
  }
}
