pipeline {
  agent none
  options {
    disableConcurrentBuilds()
    disableRestartFromStage()
    skipDefaultCheckout()
  }
  parameters {
    booleanParam(name: 'DEPLOY', defaultValue: false, description: '운영 배포')
    choice(name: 'RECOVERY', choices: ['unverified', 'compatible', 'bootstrap'], description: '이전 이미지와 스키마 호환성 확인 또는 빈 DB 최초 설치')
  }
  stages {
    stage('CI') {
      agent {
        docker {
          label 'docker-host'
          image 'docs-hunter-ci:local'
          args "--network host --group-add ${env.DOCKER_GID} -v /var/run/docker.sock:/var/run/docker.sock"
        }
      }
      environment {
        HOME = '/tmp/jenkins'
        CI = 'true'
      }
      stages {
        stage('Verify') {
          steps {
            deleteDir()
            checkout scm
            script {
              env.REVISION = sh(returnStdout: true, script: 'git rev-parse HEAD').trim()
              env.IMAGE_PREFIX = 'docs-hunter-ci'
              env.IMAGE_TAG = "${env.REVISION}-${env.BUILD_NUMBER}"
            }
            sh 'mkdir -p "$HOME" && pnpm install --frozen-lockfile'
            sh 'bash deploy/test.sh'
            sh 'bash deploy/check.sh'
          }
        }
        stage('Images') {
          steps { sh 'bash deploy/compose-build.sh' }
        }
        stage('Mock acceptance') {
          steps {
            sh 'SKIP_BUILD=1 bash deploy/compose-test.sh'
          }
        }
        stage('Publish') {
          when { branch 'main'; expression { !env.CHANGE_ID } }
          steps {
            withCredentials([usernamePassword(credentialsId: 'docs-hunter-registry', usernameVariable: 'REGISTRY_USER', passwordVariable: 'REGISTRY_PASSWORD')]) {
              sh 'bash deploy/publish.sh'
            }
            archiveArtifacts artifacts: 'deploy/images.env,deploy/compose.yaml', fingerprint: true
          }
        }
        stage('Approve deployment') {
          when { branch 'main'; expression { params.DEPLOY && !env.CHANGE_ID } }
          steps {
            script {
              if (params.RECOVERY == 'unverified') {
                error('DB 호환성과 복구 절차를 먼저 확인하세요.')
              }
              timeout(time: 30, unit: 'MINUTES') {
                input message: "${env.REVISION} 공급자 검증과 DB 복구 검토 완료 (${params.RECOVERY}). 운영 배포를 승인합니까?", submitter: 'docs-hunter-release'
              }
            }
            stash name: 'release', includes: 'deploy/images.env,deploy/compose.yaml,deploy/deploy.sh,deploy/smoke.mjs'
          }
        }
      }
    }
    stage('Deploy and smoke') {
      when {
        beforeAgent true
        branch 'main'
        expression { params.DEPLOY && !env.CHANGE_ID }
      }
      agent { label 'docs-hunter-production' }
      steps {
        deleteDir()
        unstash 'release'
        sh 'bash deploy/deploy.sh'
      }
    }
  }
}
